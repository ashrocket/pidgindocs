import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { openAgentChat } from "./agent-live-chat.mjs";

test("strict WSS client completes a hybrid-only upgrade and sends nothing to a classical-only listener", async () => {
  const dir = await mkdtemp(join(tmpdir(),"pidgin-tls-"));
  try {
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
      "-addext","subjectAltName=IP:127.0.0.1","-keyout",join(dir,"key"),"-out",join(dir,"cert")],{stdio:"ignore"});
    const [key,cert] = await Promise.all([readFile(join(dir,"key")),readFile(join(dir,"cert"))]);
    for (const group of ["X25519MLKEM768","X25519"]) {
      const agentKey="pidgin_abk_"+"a".repeat(64);
      let upgrades=0;
      const server=createServer({ key,cert,minVersion:"TLSv1.3",maxVersion:"TLSv1.3",ecdhCurve:group });
      server.on("upgrade",(req,socket)=>{
        upgrades++;
        assert.equal(req.headers.authorization,`Agent ${agentKey}`);
        const accept=createHash("sha1").update(req.headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        socket.end(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: pidgin-agent-chat.v1\r\n\r\n`);
      });
      server.listen(0,"127.0.0.1"); await once(server,"listening");
      try {
        const {socket,close} = openAgentChat(`https://127.0.0.1:${server.address().port}/alice`,"one",agentKey,{ca:cert});
        try {
          const result=await new Promise((resolve,reject)=>{
            const bounds=setTimeout(()=>reject(new Error("Timed out")),3000);
            for(const type of ["open","error"]) socket.addEventListener(type,()=>{clearTimeout(bounds);resolve(type)},{once:true});
          });
          assert.equal(result,group==="X25519MLKEM768"?"open":"error");
          assert.equal(upgrades,group==="X25519MLKEM768"?1:0);
        } finally { await close(); }
      } finally { await new Promise(resolve=>server.close(resolve)); }
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});
