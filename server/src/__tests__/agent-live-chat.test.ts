import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, evictDurableObject, runInDurableObject, type D1Migration } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { sha256Hex } from "../core/auth-utils";
import app from "../core/app";
import type { Env } from "../core/types";

const env = { ...bindings, ENVIRONMENT: "test", AGENT_CHAT_LOG_KEY: btoa("a".repeat(32)) } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

async function team() {
  const t = crypto.randomUUID();
  const u = crypto.randomUUID();
  const p = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users(id,email) VALUES (?,?)").bind(u, u + "@example.test"),
    env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,'Test',?)").bind(t,t,u),
    env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')").bind(t,u),
    env.DB.prepare("INSERT INTO projects(id,team_id,slug,name,created_by_user_id) VALUES (?,?,'project','Test',?)").bind(p,t,u)
  ]);
  async function agent(permission = "write") {
    const id = crypto.randomUUID();
    const key = "pidgin_abk_" + crypto.randomUUID().replaceAll("-","").repeat(2);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO agent_identities(id,team_id,slug,name,created_by_user_id) VALUES (?,?,?,'Agent',?)").bind(id,t,id,u),
      env.DB.prepare("INSERT INTO agent_keys(key_hash,key_prefix,agent_id,created_by_user_id) VALUES (?,? ,?,?)").bind(await sha256Hex(key),key.slice(0,16),id,u),
      env.DB.prepare("INSERT INTO agent_project_grants(agent_id,project_id,permission,created_by_user_id) VALUES (?,?,?,?)").bind(id,p,permission,u)
    ]);
    return { id, key };
  }
  return { p, t, agent };
}

const HYBRID = "X25519MLKEM768";
const PQ = { tlsClientKeyExchangeGroup: HYBRID };

async function connect(project: string, key: string, after = 0, base = "", cf: Record<string, string> = PQ) {
  const req = new Request(`https://cloud.example${base}/api/agent-chat/${project}?after=${after}`, {
    cf,
    headers: { Authorization: "Agent " + key, Upgrade: "websocket", "Sec-WebSocket-Protocol": "pidgin-agent-chat.v1" },
  });
  return app.fetch(req, {...env,BASE_PATH:base}, createExecutionContext());
}

function collect(ws: WebSocket) {
  const queued: any[] = [], waiters: Array<(frame: any) => void> = [];
  ws.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(String(data));
    const waiter = waiters.shift();
    if (waiter) waiter(frame); else queued.push(frame);
  });
  ws.accept();
  return () => queued.length ? Promise.resolve(queued.shift()) : new Promise<any>(resolve => waiters.push(resolve));
}

it("delivers committed live turns to two agents and replays from a cursor", async () => {
  const { p, t, agent } = await team();
  const a = await agent(), b = await agent();
  const ar = await connect(p,a.key), br = await connect(p,b.key);
  expect(ar.status).toBe(101); expect(br.status).toBe(101);
  const aw = ar.webSocket!, bw = br.webSocket!;
  const an = collect(aw), bn = collect(bw);
  expect(await an()).toMatchObject({ type:"ready", after:0 });
  expect(await bn()).toMatchObject({ type:"ready", after:0 });
  const turn = JSON.stringify({type:"say",id:"turn-one",text:"Fictional ship ready"});
  aw.send(turn);
  const got = await bn();
  expect(got).toMatchObject({type:"turn",seq:1,agent_id:a.id,id:"turn-one",text:"Fictional ship ready"});
  expect(await an()).toEqual(got);
  expect(await an()).toMatchObject({type:"ack",seq:1,id:"turn-one"});
  aw.send(turn);
  expect(await an()).toMatchObject({type:"ack",seq:1,id:"turn-one"});
  const stub = env.AGENT_CHAT!.get(env.AGENT_CHAT!.idFromName(JSON.stringify([t,p])));
  const stored = await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql.exec("SELECT * FROM turns").toArray());
  expect(stored).toHaveLength(1);
  expect(stored[0].ciphertext).toEqual(expect.any(String));
  expect(JSON.stringify(stored)).not.toContain("Fictional ship ready");
  aw.close(); bw.close();
  await evictDurableObject(stub, {webSockets:"close"});
  const reopened = (await connect(p,b.key,0,"/fictional-solo")).webSocket!;
  const next = collect(reopened);
  expect(await next()).toEqual(got);
  expect(await next()).toMatchObject({type:"ready",after:1});
  reopened.close();
});

it("does not admit foreign teams, accept read-only sends, or deliver after key revocation", async () => {
  const { p, agent } = await team();
  const a = await agent(), b = await agent("read");
  const foreign = await (await team()).agent();
  expect((await connect(p,foreign.key)).status).toBe(404);
  expect((await connect(p,"invalid")).status).toBe(404);
  const ar = await connect(p,a.key), br = await connect(p,b.key);
  const aw = ar.webSocket!, bw = br.webSocket!;
  const an = collect(aw), bn = collect(bw);
  await an(); await bn();
  bw.send(JSON.stringify({type:"say",id:"forbidden",text:"No"}));
  expect(await bn()).toMatchObject({type:"error",code:"read_only"});
  await env.DB.prepare("UPDATE agent_keys SET revoked_at = datetime('now') WHERE agent_id = ?").bind(b.id).run();
  const closed = new Promise<number>(resolve => bw.addEventListener("close", e => resolve(e.code)));
  aw.send(JSON.stringify({type:"say",id:"allowed",text:"Only active subscribers"}));
  expect(await an()).toMatchObject({type:"turn",seq:1});
  expect(await closed).toBe(4001);
  aw.close();
});

it("refuses every connection that Cloudflare does not report as post-quantum", async () => {
  const { p, agent } = await team();
  const { key } = await agent();
  const groups = ["X25519", "P-256", "UNK", "NONE", "", "x25519mlkem768"];
  for (const cf of [...groups.map(tlsClientKeyExchangeGroup => ({ tlsClientKeyExchangeGroup })), {}]) {
    for (const base of ["", "/fictional-solo"]) {
      const res = await connect(p, key, 0, base, cf);
      expect(res.status, JSON.stringify(cf)).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: "post_quantum_required" });
    }
  }
});

it("skips the post-quantum check only for plain HTTP on loopback in development", async () => {
  const { p, agent } = await team();
  const { key } = await agent();
  const open = async (origin: string, ENVIRONMENT: string) => {
    const req = new Request(`${origin}/api/agent-chat/${p}`, {
      headers: { Authorization: "Agent " + key, Upgrade: "websocket", "Sec-WebSocket-Protocol": "pidgin-agent-chat.v1" },
    });
    return app.fetch(req, { ...env, ENVIRONMENT }, createExecutionContext());
  };
  const local = await open("http://localhost:8787", "development");
  expect(local.status).toBe(101);
  local.webSocket!.accept();
  local.webSocket!.close();
  expect((await open("https://cloud.example", "development")).status).toBe(403);
  expect((await open("https://localhost", "development")).status).toBe(403);
  expect((await open("http://localhost:8787", "production")).status).toBe(403);
  expect((await open("http://cloud.example", "development")).status).toBe(403);
});
