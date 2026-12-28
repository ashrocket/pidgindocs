// MIT PidginCore agent transport. A strict client does not offer classical fallback.
import { Agent, WebSocket } from "undici";

export function openAgentChat(base, project, agentKey, { after = 0, ca } = {}) {
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
      || !/^[a-zA-Z0-9_-]{1,64}$/.test(project) || !/^pidgin_abk_[a-f0-9]{64}$/.test(agentKey)
      || !Number.isSafeInteger(after) || after < 0) throw new Error("Invalid HTTPS tenant base, project, agent key or cursor");
  url.protocol = "wss:";
  url.pathname = `${url.pathname.replace(/\/+$/,"")}/api/agent-chat/${project}`;
  url.searchParams.set("after", String(after));
  const pool = new Agent({ connect: {
    minVersion:"TLSv1.3",
    maxVersion:"TLSv1.3",
    ecdhCurve:"X25519MLKEM768",
    maxCachedSessions:0,
    rejectUnauthorized:true,
    ...(ca ? {ca} : {}),
  }});
  try {
    const socket = new WebSocket(url,{
      protocols:["pidgin-agent-chat.v1"],
      headers:{ Authorization:`Agent ${agentKey}` },
      dispatcher:pool,
    });
    return {socket, close:() => pool.destroy()};
  } catch (error) {
    void pool.destroy();
    throw error;
  }
}
