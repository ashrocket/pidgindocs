// PidginCore: one durable room per [team, project] inside one tenant namespace.
import { DurableObject } from "cloudflare:workers";
import { liveChatBoardPrincipal } from "../agent-board";
import { encryptValue, decryptValue } from "../crypto";
import type { Env } from "../types";
import { idPattern, LIVE_CHAT_PROTOCOL, MAX_REPLAY, parseTurn, RETAIN_MS, validLogKey } from "./protocol";

const MAX_ROOM_SOCKETS = 16;
const MAX_PENDING = 32;
const MAX_AGENT_SOCKETS = 3;
const MAX_ROOM_ROWS = 10_000;
const MAX_AGENT_TURNS_PER_MINUTE = 20;
const SOCKET_TTL = 15 * 60_000;
const RECHECK_MS = 60_000;
const PURGE_MS = 60 * 60_000;
interface Admission { keyHash: string; agentId: string; teamId: string; projectId: string; after: number }
interface Peer extends Admission { expires: number }
interface Row { seq: number; agent_id: string; message_id: string; committed_ms: number; iv: string; ciphertext: string; [name: string]: SqlStorageValue }

export class AgentChatRoom extends DurableObject<Env> {
  // Serialize admission, replay and broadcast together, including async
  // credential checks, so a replay cannot miss or overtake an accepted write.
  private pending = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn);
    this.tail = next.catch(() => {});
    return next;
  }
  private sql = this.ctx.storage.sql;
  private storageReady = this.sql.exec(`CREATE TABLE IF NOT EXISTS turns (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, message_id TEXT NOT NULL,
    committed_ms INTEGER NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL,
    UNIQUE (agent_id, message_id)
  ); CREATE INDEX IF NOT EXISTS turns_time ON turns(committed_ms);
  CREATE INDEX IF NOT EXISTS turns_agent_time ON turns(agent_id, committed_ms);
  CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id = 1), pruned_through INTEGER NOT NULL);
  INSERT OR IGNORE INTO room_state (id, pruned_through) VALUES (1, 0)`);
  private sockets(tag?: string) { return this.ctx.getWebSockets(tag).filter(ws => ws.readyState === 1); }
  private async auth(peer: Admission) {
    const who = await liveChatBoardPrincipal(this.env, peer.projectId, peer.keyHash);
    return who && who.teamId === peer.teamId && who.agentId === peer.agentId ? who : null;
  }
  private async arm() {
    const now = Date.now();
    const due = now + (this.sockets().length ? RECHECK_MS : PURGE_MS);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current <= now || current > due) await this.ctx.storage.setAlarm(due);
  }
  private prune(now: number) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("UPDATE room_state SET pruned_through = max(pruned_through, coalesce((SELECT max(seq) FROM turns WHERE committed_ms <= ?), 0)) WHERE id = 1", now - RETAIN_MS);
      this.sql.exec("DELETE FROM turns WHERE committed_ms <= ?", now - RETAIN_MS);
    });
  }
  private async frame(row: Row, peer: Admission) {
    const payload: { context: string; text: string } = JSON.parse(
      await decryptValue(row, this.env.AGENT_CHAT_LOG_KEY!, "agent chat log key"));
    const context = JSON.stringify([peer.teamId,peer.projectId,row.agent_id,row.message_id,row.committed_ms]);
    if (payload.context !== context || typeof payload.text !== "string") throw new Error("log integrity check failed");
    return { type: "turn", seq: row.seq, agent_id: row.agent_id, id: row.message_id, timestamp: new Date(row.committed_ms).toISOString(),
      text: payload.text, trust: "collaborator_data" };
  }
  private out(ws: WebSocket, frame: unknown): boolean {
    try {
      if (ws.readyState !== 1) return false;
      ws.send(JSON.stringify(frame));
      return true;
    } catch {
      this.close(ws, 1013, "reconnect with last processed cursor");
      return false;
    }
  }
  private close(ws: WebSocket, code: number, reason: string) {
    try { ws.close(code, reason); } catch { /* already gone */ }
  }

  private async deliver(ws: WebSocket, peer: Peer): Promise<boolean> {
    const { pruned_through: floor } = this.sql.exec<{pruned_through:number}>("SELECT pruned_through FROM room_state WHERE id = 1").one();
    const rows = this.sql.exec<Row>("SELECT * FROM turns WHERE seq > ? ORDER BY seq LIMIT ?",peer.after,MAX_REPLAY+1).toArray();
    const replay = await Promise.all(rows.slice(0,MAX_REPLAY).map(row => this.frame(row, peer)));
    // Check the current grant after reading/decrypting, immediately before release.
    if (peer.expires <= Date.now() || !await this.auth(peer)) {
      this.close(ws,4001,"reauthenticate");
      return false;
    }
    if (peer.after < floor && !this.out(ws,{ type:"gap", pruned_through:floor })) return false;
    for (const turn of replay) if (!this.out(ws,turn)) return false;
    peer.after = replay.at(-1)?.seq ?? Math.max(peer.after,floor);
    ws.serializeAttachment(peer);
    if (rows.length > MAX_REPLAY) {
      this.out(ws,{type:"catch_up",after:peer.after});
      this.close(ws,4009,"reconnect with replay cursor");
      return false;
    }
    return true;
  }

  fetch(request: Request): Promise<Response> {
    if (this.pending >= MAX_PENDING) return Promise.resolve(new Response(null,{status:429,headers:{"Retry-After":"5"}}));
    this.pending++;
    return this.serialize(async () => {
      void this.storageReady;
      if (new URL(request.url).pathname !== "/connect" || request.headers.get("Upgrade") !== "websocket") return new Response(null,{status:404});
      if (!validLogKey(this.env.AGENT_CHAT_LOG_KEY)) return new Response(null,{status:503});
      let peer: Peer;
      try {
        const input = JSON.parse(request.headers.get("X-Agent-Chat-Admission") ?? "") as Admission;
        if (!input || !/^[a-f0-9]{64}$/.test(input.keyHash) || !idPattern.test(input.agentId)
          || !idPattern.test(input.teamId) || !idPattern.test(input.projectId)
          || !Number.isSafeInteger(input.after) || input.after < 0) return new Response(null,{status:400});
        peer = { ...input, expires: Date.now() + SOCKET_TTL };
      } catch { return new Response(null,{status:400}); }

      if (!await this.auth(peer)) return new Response(null,{status:404});
      if (this.sockets().length >= MAX_ROOM_SOCKETS || this.sockets(peer.agentId).length >= MAX_AGENT_SOCKETS) {
        return new Response(null,{status:429,headers:{"Retry-After":"5"}});
      }
      this.prune(Date.now());
      const { pruned_through: floor } = this.sql.exec<{pruned_through:number}>("SELECT pruned_through FROM room_state WHERE id = 1").one();
      const { head } = this.sql.exec<{head:number}>("SELECT coalesce(max(seq), ?) AS head FROM turns", floor).one();
      if (peer.after > head) return Response.json({error:"cursor_ahead",head},{status:409});
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server,[peer.agentId]);
      server.serializeAttachment(peer); // only key hash, never the bearer credential
      await this.arm();
      try {
        if (await this.deliver(server,peer)) {
          this.out(server,{ type:"ready", after:peer.after, expires_at:new Date(peer.expires).toISOString(), trust:"collaborator_data" });
        }
      } catch {
        this.close(server,1011,"reconnect with last processed cursor");
      }
      return new Response(null,{status:101,webSocket:client,headers:{"Sec-WebSocket-Protocol":LIVE_CHAT_PROTOCOL,"Cache-Control":"private, no-store"}});
    }).finally(() => { this.pending--; });
  }

  webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (this.pending >= MAX_PENDING) {
      this.close(ws,1013,"reconnect with last processed cursor");
      return Promise.resolve();
    }
    const turn = parseTurn(data);
    if (!turn) {
      this.close(ws,1008,"invalid or oversized turn");
      return Promise.resolve();
    }
    this.pending++;
    return this.serialize(async () => {
      if (ws.readyState !== 1) return;
      const peer = ws.deserializeAttachment() as Peer | null;
      const key = this.env.AGENT_CHAT_LOG_KEY;
      if (!peer || peer.expires <= Date.now() || !validLogKey(key)) return this.close(ws,4001,"reauthenticate");
      const now = Date.now();
      const who = await this.auth(peer);
      if (!who) return this.close(ws,4001,"reauthenticate");
      if (who.permission !== "write") { this.out(ws,{type:"error",code:"read_only"}); return; }
      this.prune(now);

      const prior = this.sql.exec<Row>("SELECT * FROM turns WHERE agent_id = ? AND message_id = ?",peer.agentId,turn.id).toArray()[0];
      if (prior) {
        const old = await this.frame(prior,peer);
        this.out(ws, old.text === turn.text ? {type:"ack",id:turn.id,seq:prior.seq} : {type:"error",code:"id_conflict"});
        return;
      }
      const { total } = this.sql.exec<{total:number}>("SELECT count(*) AS total FROM turns").one();
      if (total >= MAX_ROOM_ROWS) { this.out(ws,{type:"error",code:"retention_capacity"}); return; }
      const { recent } = this.sql.exec<{recent:number}>("SELECT count(*) AS recent FROM turns WHERE agent_id = ? AND committed_ms > ?",peer.agentId,now-60_000).one();
      if (recent >= MAX_AGENT_TURNS_PER_MINUTE) { this.out(ws,{type:"error",code:"rate_limit"}); return; }

      const context = JSON.stringify([peer.teamId,peer.projectId,peer.agentId,turn.id,now]);
      const encrypted = await encryptValue(JSON.stringify({context,text:turn.text}),key,"agent chat log key");
      await this.arm();
      const row = this.sql.exec<Row>(`INSERT INTO turns (agent_id,message_id,committed_ms,iv,ciphertext)
        VALUES (?,?,?,?,?) RETURNING *`,peer.agentId,turn.id,now,encrypted.iv,encrypted.ciphertext).one();
      // No acknowledgement or fan-out until the durable write is confirmed.
      await this.ctx.storage.sync();
      for (const other of this.sockets()) {
        const recipient = other.deserializeAttachment() as Peer | null;
        if (!recipient) this.close(other,4001,"reauthenticate");
        else await this.deliver(other,recipient).catch(() => this.close(other,1011,"reconnect with last processed cursor"));
      }
      this.out(ws,{type:"ack",id:turn.id,seq:row.seq});
    }).catch(() => this.close(ws,1011,"reconnect with last processed cursor")).finally(() => { this.pending--; });
  }

  alarm(): Promise<void> {
    return this.serialize(async () => {
      this.prune(Date.now());
      try {
        for (const ws of this.sockets()) {
          const peer = ws.deserializeAttachment() as Peer | null;
          if (!validLogKey(this.env.AGENT_CHAT_LOG_KEY) || !peer) this.close(ws,4001,"reauthenticate");
          else await this.deliver(ws,peer).catch(() => this.close(ws,1011,"reconnect with last processed cursor"));
        }
      } finally {
        if (this.sockets().length || this.sql.exec("SELECT 1 FROM turns LIMIT 1").toArray().length) await this.arm();
      }
    });
  }
}
