import { describe, expect, it } from "vitest";
import type { Env } from "../core/types";
import { DesignCheckError } from "../core/design-check/types";
import {
  browserRenderer,
  collectScript,
  collectStyles,
  evidenceFromRendered,
  usesFromRendered,
} from "../core/design-check/page-render";
import type { BrowserLike, DialogLike, PageLike, RawStyle, RenderedPage, RequestLike } from "../core/design-check/page-render";

const PLAIN_STYLE = {
  visibility: "visible",
  opacity: "1",
  color: "rgb(0, 0, 0)",
  fontFamily: "Arial",
  fontSize: "16px",
  fontWeight: "400",
  backgroundColor: "transparent",
  borderTopWidth: "0px",
  borderTopStyle: "none",
  borderTopColor: "rgb(0, 0, 0)",
  borderRightWidth: "0px",
  borderRightStyle: "none",
  borderRightColor: "rgb(0, 0, 0)",
  borderBottomWidth: "0px",
  borderBottomStyle: "none",
  borderBottomColor: "rgb(0, 0, 0)",
  borderLeftWidth: "0px",
  borderLeftStyle: "none",
  borderLeftColor: "rgb(0, 0, 0)",
  borderTopLeftRadius: "0px",
  fill: "none",
  stroke: "none",
};

type FakeStyle = Partial<typeof PLAIN_STYLE>;

/** A fake element. Its computed style is carried on `style`, which the fake styleOf returns. */
function fakeEl(tag: string, opts: { text?: string; className?: string; rects?: number; style?: FakeStyle } = {}): any {
  return {
    tagName: tag.toUpperCase(),
    className: opts.className ?? "",
    childNodes: opts.text === undefined ? [] : [{ nodeType: 3, textContent: opts.text }],
    getClientRects: () => new Array(opts.rects ?? 1).fill(null),
    style: { ...PLAIN_STYLE, ...(opts.style ?? {}) },
  };
}

/** A fake document over a list of elements. */
function fakeDoc(elements: any[], extra: { title?: string; innerText?: string } = {}): any {
  return {
    querySelectorAll: () => elements,
    title: extra.title ?? "Title",
    body: { innerText: extra.innerText ?? "" },
  };
}

const styleOf = (el: any) => el.style;

function collect(elements: any[], extra?: { title?: string; innerText?: string }) {
  return collectStyles(fakeDoc(elements, extra), styleOf);
}

function findRaw(raw: RawStyle[], property: string, value: string) {
  return raw.find((r) => r.property === property && r.value === value);
}

describe("collectStyles", () => {
  it("records colour, font family, size and weight for an element with text", () => {
    const census = collect([
      fakeEl("p", {
        text: "Hello",
        style: { color: "rgb(26, 20, 48)", fontFamily: "Poppins", fontSize: "18px", fontWeight: "700" },
      }),
    ]);
    expect(census.elements).toBe(1);
    expect(findRaw(census.raw, "color", "rgb(26, 20, 48)")?.count).toBe(1);
    expect(findRaw(census.raw, "font-family", "Poppins")?.count).toBe(1);
    expect(findRaw(census.raw, "font-size", "18px")?.count).toBe(1);
    expect(findRaw(census.raw, "font-weight", "700")?.count).toBe(1);
  });

  it("records a background but no colour for an element without text", () => {
    const census = collect([fakeEl("div", { style: { backgroundColor: "rgb(255, 255, 255)" } })]);
    expect(census.raw.some((r) => r.property === "color")).toBe(false);
    expect(findRaw(census.raw, "background-color", "rgb(255, 255, 255)")?.count).toBe(1);
  });

  it("does not record transparent or rgba(0, 0, 0, 0) backgrounds", () => {
    const census = collect([
      fakeEl("div", { style: { backgroundColor: "transparent" } }),
      fakeEl("div", { style: { backgroundColor: "rgba(0, 0, 0, 0)" } }),
    ]);
    expect(census.raw.some((r) => r.property === "background-color")).toBe(false);
  });

  it("skips elements with no client rects, hidden elements, and scripts", () => {
    const census = collect([
      fakeEl("p", { text: "gone", rects: 0, style: { color: "rgb(1, 1, 1)" } }),
      fakeEl("p", { text: "hidden", style: { visibility: "hidden", color: "rgb(2, 2, 2)" } }),
      fakeEl("p", { text: "faded", style: { opacity: "0", color: "rgb(3, 3, 3)" } }),
      fakeEl("script", { text: "var x;", style: { color: "rgb(4, 4, 4)" } }),
      fakeEl("p", { text: "shown", style: { color: "rgb(5, 5, 5)" } }),
    ]);
    expect(census.elements).toBe(1);
    expect(census.raw.map((r) => r.value)).toEqual(["rgb(5, 5, 5)", "Arial", "16px", "400"]);
  });

  it("records a border only when its width and style are live, once per colour", () => {
    const census = collect([
      fakeEl("div", {
        style: {
          borderTopWidth: "1px",
          borderTopStyle: "solid",
          borderTopColor: "rgb(10, 10, 10)",
          borderRightWidth: "1px",
          borderRightStyle: "solid",
          borderRightColor: "rgb(10, 10, 10)",
          borderBottomWidth: "2px",
          borderBottomStyle: "none",
          borderBottomColor: "rgb(99, 99, 99)",
          borderLeftWidth: "1px",
          borderLeftStyle: "hidden",
          borderLeftColor: "rgb(98, 98, 98)",
        },
      }),
    ]);
    expect(findRaw(census.raw, "border-color", "rgb(10, 10, 10)")?.count).toBe(1);
    expect(census.raw.some((r) => r.value === "rgb(99, 99, 99)")).toBe(false);
    expect(census.raw.some((r) => r.value === "rgb(98, 98, 98)")).toBe(false);
  });

  it("records fill and stroke for SVG shapes", () => {
    const census = collect([fakeEl("path", { style: { fill: "rgb(0, 128, 0)", stroke: "rgb(0, 0, 255)" } })]);
    expect(findRaw(census.raw, "fill", "rgb(0, 128, 0)")?.count).toBe(1);
    expect(findRaw(census.raw, "stroke", "rgb(0, 0, 255)")?.count).toBe(1);
  });

  it("records a radius only on a box with a background or a border", () => {
    const census = collect([
      fakeEl("div", { style: { backgroundColor: "rgb(1, 2, 3)", borderTopLeftRadius: "8px" } }),
      fakeEl("div", { style: { borderTopLeftRadius: "4px" } }),
    ]);
    expect(findRaw(census.raw, "border-radius", "8px")?.count).toBe(1);
    expect(census.raw.some((r) => r.value === "4px")).toBe(false);
  });

  it("records no colour for an element whose text is blank", () => {
    const census = collect([fakeEl("p", { text: " \n ", style: { color: "rgb(4, 5, 6)" } })]);
    expect(census.raw.some((r) => r.property === "color")).toBe(false);
  });

  it("skips BR and STYLE elements", () => {
    const census = collect([
      fakeEl("br", { style: { backgroundColor: "rgb(1, 1, 1)" } }),
      fakeEl("style", { text: "p {}", style: { color: "rgb(2, 2, 2)" } }),
    ]);
    expect(census.elements).toBe(0);
    expect(census.raw).toEqual([]);
  });

  it("adds counts across elements with the same value and sorts by count", () => {
    const census = collect([
      fakeEl("p", { text: "a", style: { color: "rgb(9, 9, 9)" } }),
      fakeEl("p", { text: "b", style: { color: "rgb(9, 9, 9)" } }),
      fakeEl("p", { text: "c", style: { color: "rgb(8, 8, 8)" } }),
    ]);
    expect(findRaw(census.raw, "color", "rgb(9, 9, 9)")?.count).toBe(2);
    const counts = census.raw.map((r) => r.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it("caps samples at three and builds them from tag, classes and text", () => {
    const elements = [1, 2, 3, 4].map((n) =>
      fakeEl("h2", { text: `  Heading   ${n} with a long text that is cut off here  `, className: "hero title extra", style: { color: "rgb(7, 7, 7)" } }),
    );
    const census = collect(elements);
    const color = findRaw(census.raw, "color", "rgb(7, 7, 7)");
    expect(color?.count).toBe(4);
    expect(color?.samples).toHaveLength(3);
    expect(color?.samples[0]).toBe('h2.hero.title "Heading 1 with a long text tha"');
  });

  it("uses the class name only when it is a string", () => {
    const svg = fakeEl("path", { style: { fill: "rgb(1, 1, 1)" } });
    svg.className = { baseVal: "icon" };
    const census = collect([svg]);
    expect(findRaw(census.raw, "fill", "rgb(1, 1, 1)")?.samples).toEqual(["path"]);
  });

  it("stops after 6000 elements", () => {
    const elements = Array.from({ length: 6100 }, () => fakeEl("p", { text: "x", style: { color: "rgb(3, 3, 3)" } }));
    const census = collect(elements);
    expect(census.elements).toBe(6000);
    expect(findRaw(census.raw, "color", "rgb(3, 3, 3)")?.count).toBe(6000);
  });

  it("reads the title and the body text length", () => {
    const census = collect([], { title: "x".repeat(250), innerText: "hello world" });
    expect(census.title).toHaveLength(200);
    expect(census.textLength).toBe(11);
  });
});

describe("collectScript", () => {
  it("is a self-contained script that defines __name and reads computed styles", () => {
    const script = collectScript();
    expect(script.startsWith("(() => {")).toBe(true);
    expect(script).toContain("const __name");
    expect(script).toContain("getComputedStyle");
    expect(script).toContain(collectStyles.toString());
  });
});

type Calls = { continued: string[]; aborted: string[]; closed: number; dismissed: number; dialogReadyAtGoto: boolean };

interface FakeScript {
  requests: string[];
  gotoError?: Error;
  gotoNever?: boolean;
  finalUrl?: string;
  census?: unknown;
  evaluateError?: Error;
  closeError?: Error;
  dialogs?: number;
  dismissError?: Error;
}

const VALID_CENSUS = {
  title: "Hi",
  elements: 10,
  textLength: 100,
  raw: [{ property: "color", value: "rgb(26, 20, 48)", count: 3, samples: ["p"] }],
};

/** A fake launcher whose page replays the script's requests during navigation. */
function fakeLauncher(script: Partial<FakeScript> = {}) {
  const calls: Calls = { continued: [], aborted: [], closed: 0, dismissed: 0, dialogReadyAtGoto: false };
  let handler: ((req: RequestLike) => void) | undefined;
  let dialogHandler: ((dialog: DialogLike) => void) | undefined;
  const page: PageLike = {
    setViewport: async () => {},
    setRequestInterception: async () => {},
    on: (event: string, h: any) => {
      if (event === "dialog") dialogHandler = h;
      else handler = h;
      return undefined;
    },
    goto: async () => {
      calls.dialogReadyAtGoto = dialogHandler !== undefined;
      for (let d = 0; d < (script.dialogs ?? 0); d++) {
        dialogHandler?.({
          dismiss: async () => {
            calls.dismissed++;
            if (script.dismissError) throw script.dismissError;
          },
        });
      }
      for (const url of script.requests ?? []) {
        handler?.({
          url: () => url,
          continue: async () => {
            calls.continued.push(url);
          },
          abort: async () => {
            calls.aborted.push(url);
          },
        });
      }
      if (script.gotoNever) return new Promise(() => {});
      if (script.gotoError) throw script.gotoError;
      return {};
    },
    url: () => script.finalUrl ?? "https://example.com/",
    evaluate: async () => {
      if (script.evaluateError) throw script.evaluateError;
      return script.census ?? VALID_CENSUS;
    },
  };
  const browser: BrowserLike = {
    newPage: async () => page,
    close: async () => {
      calls.closed++;
      if (script.closeError) throw script.closeError;
    },
  };
  const launch = async () => browser;
  return { launch, calls };
}

function rendererWith(script: Partial<FakeScript>) {
  const { launch, calls } = fakeLauncher(script);
  const env = { BROWSER: {} } as unknown as Env;
  const renderer = browserRenderer(env, launch);
  if (!renderer) throw new Error("expected a renderer");
  return { renderer, calls };
}

describe("browserRenderer", () => {
  it("returns null without the BROWSER binding", () => {
    expect(browserRenderer({} as Env)).toBeNull();
  });

  it("returns the census, the final URL and the blocked count on success", async () => {
    const { renderer, calls } = rendererWith({});
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(page.title).toBe("Hi");
    expect(page.elements).toBe(10);
    expect(page.finalUrl).toBe("https://example.com/");
    expect(page.blockedRequests).toBe(0);
    expect(page.raw).toHaveLength(1);
    expect(calls.closed).toBe(1);
  });

  it("continues public and data requests and aborts and counts the rest", async () => {
    const { renderer, calls } = rendererWith({
      requests: ["https://cdn.example.com/a.css", "data:image/png;base64,AA", "http://example.com/x", "https://127.0.0.1/x"],
    });
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(calls.continued).toEqual(["https://cdn.example.com/a.css", "data:image/png;base64,AA"]);
    expect(calls.aborted).toEqual(["http://example.com/x", "https://127.0.0.1/x"]);
    expect(page.blockedRequests).toBe(2);
  });

  it("refuses a URL that is not public https before launching", async () => {
    const { renderer } = rendererWith({});
    await expect(renderer.render("http://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "url_not_allowed",
    });
  });

  it("closes the browser when goto throws", async () => {
    const { renderer, calls } = rendererWith({ gotoError: new Error("net down") });
    await expect(renderer.render("https://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "render_failed",
    });
    expect(calls.closed).toBe(1);
  });

  it("closes the browser and fails with render_failed on timeout", async () => {
    const { renderer, calls } = rendererWith({ gotoNever: true });
    const error = await renderer
      .render("https://example.com/", { timeoutMs: 30, settleMs: 0 })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(DesignCheckError);
    expect(error).toMatchObject({ code: "render_failed", status: 504 });
    expect(calls.closed).toBe(1);
  });

  it("rejects a final URL that is not public https with url_not_allowed", async () => {
    const { renderer, calls } = rendererWith({ finalUrl: "http://10.0.0.1/" });
    await expect(renderer.render("https://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "url_not_allowed",
    });
    expect(calls.closed).toBe(1);
  });

  it("cleans a malformed census", async () => {
    const census = {
      title: "t".repeat(300),
      elements: "many",
      textLength: Number.NaN,
      raw: [
        { property: 1, value: "x", count: 1, samples: [] },
        { property: "color", value: "v".repeat(500), count: 2, samples: ["s".repeat(200), "b", "c", "d"] },
        ...Array.from({ length: 1000 }, () => ({ property: "color", value: "red", count: 1, samples: ["a"] })),
      ],
    };
    const { renderer } = rendererWith({ census });
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(page.title).toHaveLength(200);
    expect(page.elements).toBe(0);
    expect(page.textLength).toBe(0);
    expect(page.raw.length).toBeLessThanOrEqual(400);
    expect(page.raw[0].value).toHaveLength(300);
    expect(page.raw[0].samples[0]).toHaveLength(120);
    expect(page.raw[0].samples).toHaveLength(3);
    expect(page.raw.every((r) => typeof r.property === "string")).toBe(true);
  });

  it("closes the browser and fails with render_failed when newPage throws", async () => {
    const calls = { closed: 0 };
    const browser: BrowserLike = {
      newPage: async () => {
        throw new Error("no page for you");
      },
      close: async () => {
        calls.closed++;
      },
    };
    const renderer = browserRenderer({ BROWSER: {} } as unknown as Env, async () => browser);
    await expect(renderer?.render("https://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "render_failed",
      message: "The page could not be rendered.",
    });
    expect(calls.closed).toBe(1);
  });

  it("closes the browser and fails with render_failed when evaluate throws", async () => {
    const { renderer, calls } = rendererWith({ evaluateError: new Error("script blew up") });
    await expect(renderer.render("https://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "render_failed",
    });
    expect(calls.closed).toBe(1);
  });

  it("still returns the page when close throws", async () => {
    const { renderer, calls } = rendererWith({ closeError: new Error("already closed") });
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(page.title).toBe("Hi");
    expect(calls.closed).toBe(1);
  });

  it("keeps the render error when close throws after a failed goto", async () => {
    const { renderer, calls } = rendererWith({
      gotoError: new Error("net down"),
      closeError: new Error("already closed"),
    });
    await expect(renderer.render("https://example.com/", { settleMs: 0 })).rejects.toMatchObject({
      code: "render_failed",
      message: "The page could not be rendered.",
    });
    expect(calls.closed).toBe(1);
  });

  it("dismisses a dialog opened during navigation and still renders", async () => {
    const { renderer, calls } = rendererWith({ dialogs: 2 });
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(page.title).toBe("Hi");
    expect(calls.dialogReadyAtGoto).toBe(true);
    expect(calls.dismissed).toBe(2);
  });

  it("does not fail the render when dismiss rejects", async () => {
    const { renderer, calls } = rendererWith({ dialogs: 1, dismissError: new Error("gone") });
    const page = await renderer.render("https://example.com/", { settleMs: 0 });
    expect(page.title).toBe("Hi");
    expect(calls.dismissed).toBe(1);
  });

  it("maps other failures to render_failed with a fixed message", async () => {
    const { renderer } = rendererWith({ gotoError: new Error("secret internal detail") });
    const error = await renderer.render("https://example.com/", { settleMs: 0 }).catch((err: unknown) => err);
    expect(error).toMatchObject({
      code: "render_failed",
      status: 502,
      message: "The page could not be rendered.",
    });
    expect(String((error as Error).message)).not.toContain("secret");
  });
});

describe("usesFromRendered", () => {
  it("normalises colours, font families, sizes, weights, radii and merges counts", () => {
    const raw: RawStyle[] = [
      { property: "color", value: "rgb(26, 20, 48)", count: 3, samples: ["p"] },
      { property: "background-color", value: "rgb(26, 20, 48)", count: 2, samples: ["div"] },
      { property: "font-family", value: '"Poppins", sans-serif', count: 4, samples: ["h1"] },
      { property: "font-size", value: "18px", count: 1, samples: ["p"] },
      { property: "font-weight", value: "700", count: 1, samples: ["h1"] },
      { property: "border-radius", value: "8px", count: 1, samples: ["div"] },
      { property: "border-color", value: "rgb(255, 0, 0)", count: 1, samples: ["div"] },
      { property: "fill", value: "rgb(0, 0, 255)", count: 1, samples: ["path"] },
      { property: "stroke", value: "rgb(0, 128, 0)", count: 1, samples: ["path"] },
    ];
    const uses = usesFromRendered(raw);
    const find = (property: string) => uses.find((u) => u.property === property);
    expect(find("color")).toMatchObject({ category: "color", value: "#1a1430", raw: "#1a1430", count: 3 });
    expect(find("background-color")).toMatchObject({ category: "color", value: "#1a1430", count: 2 });
    expect(find("font-family")).toMatchObject({ category: "font-family", value: "poppins", raw: '"Poppins", sans-serif' });
    expect(find("font-size")).toMatchObject({ category: "font-size", value: "18", raw: "18px" });
    expect(find("font-weight")).toMatchObject({ category: "font-weight", value: "700" });
    expect(find("border-radius")).toMatchObject({ category: "radius", value: "8" });
    expect(find("border-color")).toMatchObject({ category: "color", value: "#ff0000" });
    expect(find("fill")).toMatchObject({ category: "color", value: "#0000ff" });
    expect(find("stroke")).toMatchObject({ category: "color", value: "#008000" });
  });

  it("merges identical property and value pairs into one use", () => {
    const uses = usesFromRendered([
      { property: "color", value: "rgb(1, 2, 3)", count: 2, samples: ["p"] },
      { property: "color", value: "rgb(1, 2, 3)", count: 5, samples: ["h1"] },
    ]);
    expect(uses).toHaveLength(1);
    expect(uses[0].count).toBe(7);
  });
});

function renderedPage(overrides: Partial<RenderedPage> = {}): RenderedPage {
  return {
    title: "Home",
    elements: 40,
    textLength: 500,
    raw: [],
    finalUrl: "https://example.com/",
    blockedRequests: 0,
    ...overrides,
  };
}

describe("evidenceFromRendered", () => {
  it("gives only the size note for a normal page", () => {
    const evidence = evidenceFromRendered("https://example.com/", renderedPage());
    expect(evidence.kind).toBe("page-rendered");
    expect(evidence.title).toBe("Home");
    expect(evidence.notes).toEqual(["Rendered in a browser at 1440 by 900: 40 visible elements."]);
  });

  it("leaves the title undefined when the page has none", () => {
    expect(evidenceFromRendered("https://example.com/", renderedPage({ title: "" })).title).toBeUndefined();
  });

  it("warns when the page rendered almost nothing", () => {
    const few = evidenceFromRendered("https://example.com/", renderedPage({ elements: 4 }));
    expect(few.notes).toContain(
      "The page rendered almost nothing. It may need sign-in, or it may refuse automated browsers.",
    );
    const little = evidenceFromRendered("https://example.com/", renderedPage({ textLength: 19 }));
    expect(little.notes.some((n) => n.startsWith("The page rendered almost nothing."))).toBe(true);
  });

  it("reports blocked requests", () => {
    const evidence = evidenceFromRendered("https://example.com/", renderedPage({ blockedRequests: 2 }));
    expect(evidence.notes).toContain("2 requests to addresses that are not public https were blocked.");
  });

  it("reports a redirect to the final host", () => {
    const evidence = evidenceFromRendered(
      "https://example.com/",
      renderedPage({ finalUrl: "https://other.example.org/home" }),
    );
    expect(evidence.notes).toContain("The address redirected to other.example.org.");
  });

  describe("the redirect note", () => {
    const REDIRECT = /^The address redirected to /;
    const redirected = (url: string, finalUrl: string): boolean =>
      evidenceFromRendered(url, renderedPage({ finalUrl })).notes.some((n) => REDIRECT.test(n));

    it("is left out when only the trailing slash, the hash or the host's letter case differs", () => {
      expect(redirected("https://example.com", "https://example.com/")).toBe(false);
      expect(redirected("https://example.com/a", "https://example.com/a#top")).toBe(false);
      expect(redirected("https://example.com/a", "https://EXAMPLE.com/a")).toBe(false);
    });

    it("is present when the host, the path or the query differs", () => {
      expect(redirected("https://example.com/", "https://www.example.com/")).toBe(true);
      expect(redirected("https://example.com/a", "https://example.com/b")).toBe(true);
      expect(redirected("https://example.com/a?x=1", "https://example.com/a?x=2")).toBe(true);
    });

    it("compares text when an address does not parse", () => {
      expect(redirected("not a url", "not a url")).toBe(false);
    });
  });
});
