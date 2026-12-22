import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../core/types";
import { buildAPNsPayload, pushDeployment, sendPushNotification } from "../core/push/apns";

describe("pushDeployment", () => {
  it("names the deployment by WORKER_URL, base path included", () => {
    expect(pushDeployment({ WORKER_URL: "https://docs.example.com" })).toBe("https://docs.example.com");
    expect(pushDeployment({ WORKER_URL: "https://example.com/alice/" })).toBe("https://example.com/alice");
    expect(pushDeployment({ WORKER_URL: "  " })).toBeUndefined();
  });
});

describe("buildAPNsPayload", () => {
  // An app signed in to several deployments routes a tap or an inline reply by
  // this key, and a notification service extension may add to any push.
  it("names its deployment and is mutable for every push type", () => {
    for (const type of ["message", "question", "document", "artifact", "chat", "agent_board", "inbox_item"]) {
      const payload = buildAPNsPayload("t", "b", "id-1", type, "https://example.com/alice");
      expect(payload.deployment, type).toBe("https://example.com/alice");
      expect(payload.aps["mutable-content"], type).toBe(1);
    }
  });

  it("leaves the deployment out when none is known", () => {
    expect(buildAPNsPayload("t", "b", "id-1", "message")).not.toHaveProperty("deployment");
  });

  it("keeps each type's own keys", () => {
    expect(buildAPNsPayload("t", "b", "q-1", "question", "https://docs.example.com").aps.category).toBe("QUESTION_REPLY");
    expect(buildAPNsPayload("t", "b", "d-1", "document").aps["content-available"]).toBe(1);
    expect(buildAPNsPayload("t", "b", "c-1", "chat")).toMatchObject({ conversationId: "c-1", aps: { category: "CHAT_MESSAGE" } });
    expect(buildAPNsPayload("t", "b", "p-1", "agent_board")).not.toHaveProperty("msg_id");
  });
});

describe("sendPushNotification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the deployment from WORKER_URL", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const bytes = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    // A throwaway key made for this test, wrapped as PEM.
    const label = ["PRIVATE", "KEY"].join(" ");
    const key = [`-----BEGIN ${label}-----`, btoa(String.fromCharCode(...bytes)), `-----END ${label}-----`].join("\n");
    const devices = [{ token: "phone", platform: "ios", bundle_id: null, apns_environment: "sandbox" }];
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: devices }), run: async () => ({ success: true }) }) }) };
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200 });
    });
    const env = {
      DB: db as unknown as D1Database,
      APNS_KEY_ID: "key",
      APNS_TEAM_ID: "team",
      APNS_PRIVATE_KEY: key,
      APNS_IOS_TOPIC: "com.example.docs.ios",
      WORKER_URL: "https://example.com/alice",
      ENVIRONMENT: "test",
    } as unknown as Env;
    await sendPushNotification(env, "New", "body", "msg-1", "message", "user-1");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ deployment: "https://example.com/alice", msg_id: "msg-1" });
  });
});
