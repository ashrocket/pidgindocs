// Pure unit tests for the artifact attribute helpers and the frame page. No database.
import { describe, expect, it } from "vitest";
import {
  attributePrefixes,
  attributesBlock,
  contentUsesAttributes,
  frameNonce,
} from "../core/artifacts/attributes";
import {
  FRAME_SANDBOX,
  artifactFrameCsp,
  artifactFrameHostScript,
  artifactFramePage,
  type ArtifactFrameInput,
} from "../core/artifacts/frame";

function frameInput(overrides: Partial<ArtifactFrameInput> = {}): ArtifactFrameInput {
  return {
    base: "/alice",
    origin: "https://example.test",
    artifactId: "art-1",
    version: 3,
    title: "Report",
    favicon: "📄",
    language: "en",
    scriptNonce: "abc",
    bridgeNonce: "n0nce-value-000000",
    query: { token: "tok", expires: "9" },
    barHtml: "<header>bar</header>",
    barStyle: "<style>.bar{}</style>",
    preferences: { defaults: { "autoplay.disabled": false }, frameNames: ["autoplay.disabled"] },
    storagePrefix: "pidgin",
    ...overrides,
  };
}

function configOf(page: string): Record<string, unknown> {
  const match = page.match(/<script type="application\/json" id="artifact-frame-config">([\s\S]*?)<\/script>/);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]);
}

describe("attributes", () => {
  it("prefixes are the core slug alone when no edition is installed", () => {
    expect(attributePrefixes()).toEqual(["pidgin"]);
  });

  it("detects platform attributes on start tags", () => {
    expect(contentUsesAttributes('<audio data-pidgin-autoplay="scroll" src="x">')).toBe(true);
    expect(contentUsesAttributes("<video data-pidgin-autoplay>")).toBe(true);
    expect(contentUsesAttributes('<button data-pidgin-on="clicked:play(#a)">')).toBe(true);
    expect(contentUsesAttributes('<div class="a" data-pidgin-scroller>')).toBe(true);
    expect(contentUsesAttributes("<AUDIO DATA-PIDGIN-AUTOPLAY>")).toBe(true);
    expect(contentUsesAttributes('<audio title="A > B" data-pidgin-autoplay controls>')).toBe(true);
    expect(contentUsesAttributes("<p title='x > y'><video data-pidgin-on=\"clicked:play(#v)\">")).toBe(true);
  });

  it("ignores look-alikes", () => {
    expect(contentUsesAttributes("<video autoplay>")).toBe(false);
    expect(contentUsesAttributes("data-pidgin-autoplay")).toBe(false);
    expect(contentUsesAttributes("&lt;audio data-pidgin-autoplay&gt;")).toBe(false);
    expect(contentUsesAttributes("<div data-pidgin-autoplayer>")).toBe(false);
    expect(contentUsesAttributes("<audio data-other-autoplay>")).toBe(false);
  });

  it("accepts only well-formed frame nonces", () => {
    expect(frameNonce(crypto.randomUUID())).not.toBeNull();
    expect(frameNonce(null)).toBeNull();
    expect(frameNonce("")).toBeNull();
    expect(frameNonce("short")).toBeNull();
    expect(frameNonce("a".repeat(65))).toBeNull();
    expect(frameNonce('abc"><script>alert(1)')).toBeNull();
  });

  it("renders the script tag without a frame", () => {
    const tag = attributesBlock({ base: "/alice", artifactId: "art-1", version: 3 });
    expect(tag).toContain('src="/alice/a/assets/attributes.js"');
    expect(tag).toContain("defer");
    expect(tag).toContain('data-prefixes="pidgin"');
    expect(tag).toContain('data-version="3"');
    expect(tag).not.toContain("data-bridge-nonce");
  });

  it("adds the bridge attributes with a frame and escapes them", () => {
    const tag = attributesBlock({
      base: "/alice",
      artifactId: "art-1",
      version: 3,
      frame: { nonce: "n0nce-value-000000", parentOrigin: 'https://x"><script>' },
    });
    expect(tag).toContain("data-bridge-nonce");
    expect(tag).toContain("data-parent-origin");
    expect(tag).toContain("&quot;");
    expect(tag).not.toContain('x"><script>');
  });
});

describe("frame", () => {
  it("opens links through the shell only for http, https and mailto, with no opener", () => {
    const host = artifactFrameHostScript();
    expect(host).toContain("'open-link'");
    expect(host).toContain("window.open(url.href, '_blank', 'noopener,noreferrer')");
    expect(host).toContain("href.length > 2048");
    expect(FRAME_SANDBOX).toBe("allow-scripts allow-downloads");
  });

  it("builds a CSP with nonce script, no unsafe-inline script and no unsafe-eval", () => {
    const csp = artifactFrameCsp("abc", "https://example.test", "/alice");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-abc'");
    expect(csp).toContain("frame-src https://example.test/alice/a/");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'self'");
    const scriptSrc = csp.split(";").map(part => part.trim()).find(part => part.startsWith("script-src"));
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("sandboxes the iframe without allow-same-origin", () => {
    const page = artifactFramePage(frameInput());
    expect(page).toContain(`sandbox="${FRAME_SANDBOX}"`);
    expect(page).toContain('allow="autoplay; fullscreen"');
    expect(page).not.toContain("allow-same-origin");
  });

  it("gives the iframe no src attribute", () => {
    const page = artifactFramePage(frameInput());
    const tag = page.match(/<iframe[^>]*>/)![0];
    expect(tag).not.toMatch(/\ssrc=/);
  });

  it("escapes the title", () => {
    const page = artifactFramePage(frameInput({ title: "</title><script>alert(1)</script>" }));
    expect(page).not.toContain("</title><script>alert(1)</script>");
    expect(page).toContain("&lt;/title&gt;&lt;script&gt;");
  });

  it("keeps a hostile query value from closing the config element", () => {
    const page = artifactFramePage(
      frameInput({ query: { token: "</script><script>alert(1)</script>", expires: "9" } }),
    );
    expect(page).not.toContain("</script><script>alert(1)");
    expect(page).toContain("%3C%2Fscript%3E");
  });

  it("escapes < in the config JSON so a storage prefix cannot close the element", () => {
    const hostile = "</script><script>alert(1)</script>";
    const page = artifactFramePage(frameInput({ storagePrefix: hostile }));
    expect(page).toContain("\\u003c/script");
    expect(page).not.toContain("</script><script>alert(1)");
    expect(configOf(page).storagePrefix).toBe(hostile);
  });

  it("has the media controls, with the bar hidden at first", () => {
    const page = artifactFramePage(frameInput());
    expect(page).toContain('id="autoplay-disabled"');
    expect(page).toContain("Disable autoplay");
    expect(page).toContain('id="media-toggle"');
    expect(page).toMatch(/id="media-bar"[^>]*\shidden/);
  });

  it("has exactly one executable script, carrying the nonce", () => {
    const page = artifactFramePage(frameInput());
    expect(page.match(/<script nonce="abc">/g)).toHaveLength(1);
    expect(page.match(/<script/g)).toHaveLength(2);
  });

  it("puts the config in the page, with a src under the frame path", () => {
    const config = configOf(artifactFramePage(frameInput()));
    const src = String(config.src);
    expect(src.startsWith("https://example.test/alice/a/art-1?")).toBe(true);
    const query = new URL(src).searchParams;
    expect(query.get("frame")).toBe("n0nce-value-000000");
    expect(query.get("v")).toBe("3");
    expect(query.get("token")).toBe("tok");
    expect(query.get("expires")).toBe("9");
    expect(config.prefsUrl).toBe("/alice/api/viewer/preferences");
  });

  it("host script checks the source, the opaque origin and the error code, and avoids innerHTML and eval", () => {
    const host = artifactFrameHostScript();
    expect(host).toContain("event.source !== frame.contentWindow");
    expect(host).toContain("'null'");
    expect(host).toContain("not_enabled");
    expect(host).toContain("'wait'");
    expect(host).toContain("settle");
    expect(host).not.toContain("innerHTML");
    expect(host).not.toContain("eval(");
    expect(host).not.toContain("`");
    expect(host).not.toContain("${");
  });
});
