import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:email", () => ({
  EmailMessage: class EmailMessage {
    constructor(public from: string, public to: string, public raw: string) {}
  },
}));

vi.mock("../core/preview/render", () => ({
  renderPreviewPng: vi.fn().mockResolvedValue(new Uint8Array()),
}));

import { handleGetDoc, handleGetInteractiveDoc } from "../core/routes/docs";
import type { Env } from "../core/types";

class MockR2Bucket {
  private readonly objects = new Map<string, string>();

  async put(key: string, value: string): Promise<void> {
    this.objects.set(key, value);
  }

  async get(key: string) {
    const value = this.objects.get(key);
    if (!value) return null;
    return { async text() { return value; } };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

class MockKV {
  private readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) || null;
  }

  async getWithMetadata(key: string): Promise<{ value: string | null; metadata: unknown }> {
    return { value: this.store.get(key) || null, metadata: null };
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

type DocRow = {
  public: number;
  created_at: string;
  doc_key: string | null;
  body: string | null;
  user_id?: string | null;
  interactive?: number;
};

class MockDB {
  readonly docs: Map<string, DocRow>;

  constructor(docs: Map<string, DocRow>) {
    this.docs = docs;
  }

  prepare(sql: string) {
    const db = this;
    return {
      bind(...binds: any[]) {
        return {
          async first<T>() {
            // resolveCallerUserId maps the session email -> a user id. The
            // session in makeEnv() resolves to test@example.com (= owner-id),
            // so private docs owned by owner-id are viewable by that session.
            if (sql.includes("FROM users WHERE email")) {
              const email = binds[0] as string;
              if (email === "test@example.com") return { id: "owner-id", email } as T;
              if (email === "other@example.com") return { id: "other-id", email } as T;
              return null;
            }
            if (sql.includes("FROM api_keys")) return null;
            if (sql.includes("type = 'document'")) {
              const row = db.docs.get(binds[0] as string);
              return (row ? { ...row, id: binds[0], team_id: null, sharing: "private" } : null) as T | null;
            }
            return null;
          },
          async all<T>() {
            if (sql.includes("AS allowed FROM messages WHERE id=? AND team_id IS ?") && sql.includes("UNION ALL SELECT id,")) {
              if (binds.length !== 8 || binds[0] !== binds[1] || binds[0] !== binds[4] || binds[4] !== binds[5]
                || binds[2] !== binds[6] || binds[3] !== null || binds[7] !== null) throw new Error("Invalid personal document access binds");
              const row = db.docs.get(binds[2] as string);
              return { results: (row ? [{ id: binds[2], allowed: Number(row.user_id === binds[0]) }] : []) as T[] };
            }
            throw new Error(`Unsupported all() query in test: ${sql}`);
          },
          async run() {
            return { success: true };
          },
        };
      },
    };
  }
}

function makeEnv(docs: Map<string, DocRow> = new Map(), r2?: MockR2Bucket) {
  const DOCS = r2 || new MockR2Bucket();
  const SESSIONS = new MockKV();
  SESSIONS.put("session:test-session", "test@example.com");

  return {
    DB: new MockDB(docs) as unknown as D1Database,
    DOCS: DOCS as unknown as R2Bucket,
    SESSIONS: SESSIONS as unknown as KVNamespace,
    ENHANCE_QUEUE: { send: async () => {} } as unknown as Env["ENHANCE_QUEUE"],
    API_KEY: "test-key",
    OWNER_EMAIL: "test@example.com",
    APNS_KEY_ID: "",
    APNS_TEAM_ID: "",
    APNS_PRIVATE_KEY: "",
    WORKER_URL: "https://pidgin.example.com",
    ENVIRONMENT: "test",
  } satisfies Env;
}

const fakeCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("interactive reader entry", () => {
  const docs = () => new Map<string, DocRow>([["interactive-reader", { public: 0, created_at: "2026-11-10T12:00:00Z", doc_key: null, body: '<h2>Report</h2><p>Stored report</p><script>window.originalRuns=true</script>', user_id: "owner-id", interactive: 1 }]]);
  const browser = (query = "") => new Request("https://example.test/alice/idoc/interactive-reader" + query, { headers: { Cookie: "session=test-session", "Accept-Language": "sv" } });
  it("keeps the interactive original and gives browser readers scoped navigation", async () => {
    const env = { ...makeEnv(docs()), BASE_PATH: "/alice" };
    const response = await handleGetInteractiveDoc(browser(), env, "interactive-reader", fakeCtx);
    const html = await response.text();
    expect(html).toContain('href="/alice/workspace"');
    expect(html).toContain('href="/alice/idoc/interactive-reader?reader=1&amp;reader_lang=sv"');
    expect(html).toContain('<script>window.originalRuns=true</script>');
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts allow-downloads");
    expect(response.headers.get("Vary")).toBe("Accept-Language");
  });
  it("uses the same authorization and isolated Reader for stored interactive content", async () => {
    const env = { ...makeEnv(docs()), BASE_PATH: "/alice" };
    const denied = await handleGetInteractiveDoc(new Request("https://example.test/alice/idoc/interactive-reader?reader=1"), env, "interactive-reader", fakeCtx);
    expect(denied.status).toBe(401);
    const response = await handleGetInteractiveDoc(browser("?reader=1&reader_lang=sv&return=https://evil.invalid"), env, "interactive-reader", fakeCtx);
    const html = await response.text();
    expect(html).toContain('class="reader-content"');
    expect(html).toContain("Stored report");
    expect(html).toContain('href="/alice/idoc/interactive-reader?reader_lang=sv"');
    expect(html).not.toContain("window.originalRuns");
    expect(html).not.toContain("evil.invalid");
    expect(response.headers.get("Content-Security-Policy")).not.toContain("'unsafe-inline'");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
  it.each([
    '<script>const preview = "<head></head><body>Preview</body>";</script>',
    '<!-- Preview: <head></head><body>Preview</body> -->',
    '<meta name="preview" content="<head></head><body>Preview</body>">',
  ])("preserves tag-like authored text when adding browser navigation: %s", async (authored) => {
    const rows = docs();
    rows.get("interactive-reader")!.body = `<!doctype html><html><head>${authored}<style>header { position: fixed; }</style></head><body data-original><h1>Stored report</h1></body></html>`;
    const response = await handleGetInteractiveDoc(browser(), { ...makeEnv(rows), BASE_PATH: "/alice" }, "interactive-reader", fakeCtx);
    const html = await response.text();
    expect(html).toContain(authored);
    expect(html).toMatch(/<body data-original><nav\s/);
    expect(html).toContain('href="/alice/idoc/interactive-reader?reader=1&amp;reader_lang=sv"');
    expect(html).toContain("<h1>Stored report</h1>");
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts allow-downloads");
  });
  it("preserves signed interactive access between original and Reader without exposing app links", async () => {
    const env = { ...makeEnv(docs()), BASE_PATH: "/alice" };
    const expires = String(Date.now() + 60_000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-key"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`interactive-reader:${expires}`));
    const token = [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const address = `https://example.test/alice/idoc/interactive-reader?token=${token}&expires=${expires}`;
    const original = await (await handleGetInteractiveDoc(new Request(address), env, "interactive-reader", fakeCtx)).text();
    expect(original).toContain(`href="/alice/idoc/interactive-reader?reader=1&amp;reader_lang=en&amp;token=${token}&amp;expires=${expires}"`);
    expect(original).not.toContain('href="/alice/workspace"');
    const native = await (await handleGetInteractiveDoc(new Request(address, { headers: { Authorization: "Session test-session" } }), env, "interactive-reader", fakeCtx)).text();
    expect(native).toContain("window.originalRuns");
    expect(native).not.toContain("Reader view");
    const reader = await (await handleGetInteractiveDoc(new Request(address + "&reader=1"), env, "interactive-reader", fakeCtx)).text();
    expect(reader).toContain(`href="/alice/idoc/interactive-reader?token=${token}&amp;expires=${expires}&amp;reader_lang=en"`);
    expect(reader).not.toContain('href="/alice/workspace"');
    expect(reader).toContain("Stored report");
    const denied = await handleGetInteractiveDoc(new Request(address.replace(token, "invalid") + "&reader=1"), env, "interactive-reader", fakeCtx);
    expect(denied.status).toBe(401);
  });
  it("leaves the native app original without web navigation", async () => {
    const response = await handleGetInteractiveDoc(new Request("https://example.test/idoc/interactive-reader", { headers: { Authorization: "Session test-session" } }), makeEnv(docs()), "interactive-reader", fakeCtx);
    const html = await response.text();
    expect(html).toContain("window.originalRuns");
    expect(html).not.toContain("Reader view");
  });
});
