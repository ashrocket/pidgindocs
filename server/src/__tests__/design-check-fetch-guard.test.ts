import { describe, expect, it } from "vitest";
import { checkPublicUrl, fetchText, parseHostList } from "../core/design-check/fetch-guard";
import { DesignCheckError } from "../core/design-check/types";

function codeOf(fn: () => unknown): { code?: string; status?: number } {
  try {
    fn();
  } catch (err) {
    if (err instanceof DesignCheckError) return { code: err.code, status: err.status };
    throw err;
  }
  return {};
}

async function codeOfAsync(fn: () => Promise<unknown>): Promise<{ code?: string; status?: number }> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof DesignCheckError) return { code: err.code, status: err.status };
    throw err;
  }
  return {};
}

describe("checkPublicUrl", () => {
  it("accepts a public https address", () => {
    expect(checkPublicUrl("https://example.com/a?b=1").hostname).toBe("example.com");
  });

  it.each([
    "http://example.com",
    "https://user:pw@example.com",
    "https://example.com:8443",
    "https://localhost",
    "https://127.0.0.1",
    "https://2130706433",
    "https://0x7f.0.0.1",
    "https://[::1]",
    "https://intranet",
    "https://printer.local",
    "https://a.internal",
  ])("rejects %s with url_not_allowed", (raw) => {
    expect(codeOf(() => checkPublicUrl(raw))).toEqual({ code: "url_not_allowed", status: 400 });
  });

  it("rejects a blocked suffix and its subdomains but not a look-alike", () => {
    const opts = { blockedHostSuffixes: ["example.org"] };
    expect(codeOf(() => checkPublicUrl("https://example.org", opts))).toEqual({ code: "url_not_allowed", status: 400 });
    expect(codeOf(() => checkPublicUrl("https://x.example.org", opts))).toEqual({ code: "url_not_allowed", status: 400 });
    expect(checkPublicUrl("https://notexample.org", opts).hostname).toBe("notexample.org");
  });

  it("parses a host list", () => {
    expect(parseHostList("a.com, B.org,, ")).toEqual(["a.com", "b.org"]);
    expect(parseHostList(undefined)).toEqual([]);
  });
});

describe("fetchText", () => {
  it("follows a redirect to an allowed address and returns the final url", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "https://example.com/start") {
        return new Response(null, { status: 302, headers: { Location: "/final" } });
      }
      return new Response("<p>hi</p>", { headers: { "Content-Type": "Text/HTML" } });
    }) as typeof fetch;
    const result = await fetchText("https://example.com/start", { fetchImpl });
    expect(result.url).toBe("https://example.com/final");
    expect(result.text).toBe("<p>hi</p>");
    expect(result.contentType).toBe("text/html");
    expect(calls).toEqual(["https://example.com/start", "https://example.com/final"]);
  });

  it("rejects a redirect to a loopback address without calling it", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/" } });
    }) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl }))).toEqual({
      code: "url_not_allowed",
      status: 400,
    });
    expect(calls).toEqual(["https://example.com/"]);
  });

  it("rejects after too many redirects", async () => {
    const fetchImpl = (async () =>
      new Response(null, { status: 302, headers: { Location: "https://example.com/next" } })) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl, maxRedirects: 2 }))).toEqual({
      code: "fetch_failed",
      status: 502,
    });
  });

  it("gives fetch_failed for a status outside 2xx", async () => {
    const fetchImpl = (async () => new Response("oops", { status: 500 })) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl }))).toEqual({
      code: "fetch_failed",
      status: 502,
    });
  });

  it("cuts a body longer than maxBytes and marks it truncated", async () => {
    const fetchImpl = (async () => new Response("x".repeat(100))) as typeof fetch;
    const result = await fetchText("https://example.com/", { fetchImpl, maxBytes: 10 });
    expect(result.text).toBe("xxxxxxxxxx");
    expect(result.truncated).toBe(true);
  });

  it("returns an empty text for a response without a body", async () => {
    const fetchImpl = (async () => new Response(null, { status: 200 })) as typeof fetch;
    const result = await fetchText("https://example.com/", { fetchImpl });
    expect(result.text).toBe("");
    expect(result.truncated).toBe(false);
  });

  it("gives status 504 when the fetch throws", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl }))).toEqual({
      code: "fetch_failed",
      status: 504,
    });
  });

  it("gives status 504 without calling fetch when the deadline has passed", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("late");
    }) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl, timeoutMs: 0 }))).toEqual({
      code: "fetch_failed",
      status: 504,
    });
    expect(calls).toBe(0);
  });

  it("shares one deadline across redirect hops", async () => {
    let calls = 0;
    // The first hop answers after 40 ms with a redirect. The second hop waits on its signal,
    // so it can only finish if the 50 ms deadline for the whole call has not passed.
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const signal = init?.signal as AbortSignal;
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error("aborted"));
        const timer = setTimeout(resolve, 40);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
      if (calls === 1) return new Response(null, { status: 302, headers: { Location: "/next" } });
      return new Response("ok");
    }) as typeof fetch;
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl, timeoutMs: 50 }))).toEqual({
      code: "fetch_failed",
      status: 504,
    });
    expect(calls).toBe(2);
  });

  it("stops a stalled body at the deadline even when fetch ignores the signal", async () => {
    // The body never produces a chunk and never ends; the fake fetch never looks at the signal.
    const fetchImpl = (async () => new Response(new ReadableStream<Uint8Array>({}), { status: 200 })) as typeof fetch;
    const started = Date.now();
    expect(await codeOfAsync(() => fetchText("https://example.com/", { fetchImpl, timeoutMs: 50 }))).toEqual({
      code: "fetch_failed",
      status: 504,
    });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
