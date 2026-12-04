import { describe, expect, it } from "vitest";
import { checkCustomerEndpoint, hostMatches } from "../core/ai/router/endpoint";
import type { EndpointPolicy } from "../core/ai/router/types";

const OPEN: EndpointPolicy = { mode: "any_public_https", hosts: [], blockedHosts: ["docs.example.org"] };
const KNOWN: EndpointPolicy = {
  mode: "known_hosts",
  hosts: ["api.example.com", "*.models.example.net"],
  blockedHosts: ["blocked.models.example.net"],
};

const TOO_LONG = `https://api.example.com/${"a".repeat(2048)}`;
const REFUSED_IP_URLS = [
  "https://127.0.0.1/",
  "https://127.1/",
  "https://2130706433/",
  "https://0x7f000001/",
  "https://0177.0.0.1/",
  "https://10.0.0.5/",
  "https://192.168.1.1/",
  "https://169.254.169.254/latest/meta-data/",
  "https://8.8.8.8/",
  "https://[::1]/",
  "https://[::ffff:127.0.0.1]/",
  "https://[fd00::1]/",
];
const REFUSED_INTERNAL_URLS = [
  "https://localhost/",
  "https://foo.localhost/",
  "https://intranet/",
  "https://service.local/",
  "https://metadata.google.internal/",
  "https://db.corp/",
  "https://x.home.arpa/",
];

describe("hostMatches", () => {
  it.each([
    ["api.example.com", "api.example.com", true],
    ["API.example.com", "api.EXAMPLE.com", true],
    ["a.example.com", "*.example.com", true],
    ["a.b.example.com", "*.example.com", true],
    ["example.com", "*.example.com", false],
    ["evilexample.com", "*.example.com", false],
    ["api.example.com", "*", false],
    ["", "", false],
    ["", "*", false],
    ["api.example.com", "", false],
    ["api.example.com", "other.example.com", false],
  ])("hostMatches(%s, %s) is %s", (host, pattern, expected) => {
    expect(hostMatches(host, pattern)).toBe(expected);
  });
});

describe("checkCustomerEndpoint: accepting", () => {
  it("accepts an open-mode host and returns the url", () => {
    expect(checkCustomerEndpoint("https://api.example.com/v1", OPEN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1", host: "api.example.com" },
    });
  });

  it("keeps the query string", () => {
    expect(checkCustomerEndpoint("https://api.example.com/v1?api-version=2", OPEN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1?api-version=2", host: "api.example.com" },
    });
  });

  it("accepts listed hosts and wildcard subdomains under known_hosts", () => {
    expect(checkCustomerEndpoint("https://api.example.com/v1/messages", KNOWN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1/messages", host: "api.example.com" },
    });
    expect(checkCustomerEndpoint("https://eu.models.example.net/v1", KNOWN)).toEqual({
      ok: true,
      value: { url: "https://eu.models.example.net/v1", host: "eu.models.example.net" },
    });
  });

  it("refuses hosts not on the list under known_hosts", () => {
    expect(checkCustomerEndpoint("https://other.example.com/", KNOWN)).toEqual({
      ok: false,
      errors: ["endpoint host is not on the allowed list"],
    });
    expect(checkCustomerEndpoint("https://models.example.net/", KNOWN).ok).toBe(false);
    expect(checkCustomerEndpoint("https://evilmodels.example.net/", KNOWN).ok).toBe(false);
  });
});

describe("checkCustomerEndpoint: blocked hosts", () => {
  it("refuses a blocked host under open mode", () => {
    expect(checkCustomerEndpoint("https://docs.example.org/", OPEN)).toEqual({
      ok: false,
      errors: ["endpoint host is blocked"],
    });
  });

  it("refuses a blocked host under known_hosts", () => {
    expect(checkCustomerEndpoint("https://blocked.models.example.net/", KNOWN)).toEqual({
      ok: false,
      errors: ["endpoint host is blocked"],
    });
  });
});

describe("checkCustomerEndpoint: refusals", () => {
  it.each(["http://api.example.com/", "ftp://api.example.com/", "file:///etc/passwd", "javascript:alert(1)"])(
    "refuses non-https %s",
    (input) => {
      expect(checkCustomerEndpoint(input, OPEN)).toEqual({ ok: false, errors: ["endpoint must use https"] });
    },
  );

  it.each(["https://user:pw@api.example.com/", "https://api.example.com@evil.example.net/"])(
    "refuses credentials in %s",
    (input) => {
      expect(checkCustomerEndpoint(input, OPEN)).toEqual({
        ok: false,
        errors: ["endpoint must not contain credentials"],
      });
    },
  );

  it("refuses a port other than 443", () => {
    expect(checkCustomerEndpoint("https://api.example.com:8443/", OPEN)).toEqual({
      ok: false,
      errors: ["endpoint must use port 443"],
    });
  });

  it("accepts explicit port 443 and drops it from the url", () => {
    expect(checkCustomerEndpoint("https://api.example.com:443/v1", OPEN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1", host: "api.example.com" },
    });
  });

  it("refuses a fragment", () => {
    expect(checkCustomerEndpoint("https://api.example.com/v1#x", OPEN)).toEqual({
      ok: false,
      errors: ["endpoint must not contain a fragment"],
    });
  });

  it.each(REFUSED_IP_URLS)("refuses the IP form %s under open mode", (input) => {
    expect(checkCustomerEndpoint(input, OPEN).ok).toBe(false);
  });

  it.each(REFUSED_INTERNAL_URLS)("refuses the internal name %s under open mode", (input) => {
    expect(checkCustomerEndpoint(input, OPEN).ok).toBe(false);
  });

  it.each([" https://api.example.com/", "https://api.example.com/\n", "https://api.example.com/a b", "https://api.example.com/\u0000"])(
    "refuses whitespace or control characters in %j",
    (input) => {
      expect(checkCustomerEndpoint(input, OPEN)).toEqual({
        ok: false,
        errors: ["endpoint must not contain spaces or control characters"],
      });
    },
  );

  it.each([undefined, 42, null, {}, ""])("refuses the non-string or empty input %j", (input) => {
    expect(checkCustomerEndpoint(input, OPEN)).toEqual({
      ok: false,
      errors: ["endpoint must be a URL of at most 2048 characters"],
    });
  });

  it("refuses a url longer than 2048 characters", () => {
    expect(checkCustomerEndpoint(TOO_LONG, OPEN)).toEqual({
      ok: false,
      errors: ["endpoint must be a URL of at most 2048 characters"],
    });
  });
});

describe("checkCustomerEndpoint: normalisation", () => {
  it("lowercases the host", () => {
    expect(checkCustomerEndpoint("https://API.Example.COM/v1", OPEN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1", host: "api.example.com" },
    });
  });

  it("removes one trailing dot from the host and accepts it under known_hosts", () => {
    expect(checkCustomerEndpoint("https://api.example.com./v1", KNOWN)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1", host: "api.example.com" },
    });
  });

  it("does not let a backslash move the host to another name", () => {
    const result = checkCustomerEndpoint("https://api.example.com\\@evil.example.net/x", KNOWN);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.host).toBe("api.example.com");
    expect(result.value.url.startsWith("https://api.example.com/")).toBe(true);
    expect(new URL(result.value.url).hostname).toBe("api.example.com");
  });
});

describe("checkCustomerEndpoint, found in review", () => {
  const open: EndpointPolicy = { mode: "any_public_https", hosts: [], blockedHosts: [] };

  it("refuses an empty fragment, which the parser reports as no fragment", () => {
    expect(checkCustomerEndpoint("https://api.example.com/#", open)).toEqual({ ok: false, errors: ["endpoint must not contain a fragment"] });
    expect(checkCustomerEndpoint("https://api.example.com/path?x=#", open)).toEqual({ ok: false, errors: ["endpoint must not contain a fragment"] });
  });

  it("refuses a reserved suffix written in capitals", () => {
    expect(checkCustomerEndpoint("https://foo.LOCAL/", open).ok).toBe(false);
    expect(checkCustomerEndpoint("https://Metadata.Google.INTERNAL/", open).ok).toBe(false);
  });

  it("refuses an address written with full-width or circled digits", () => {
    expect(checkCustomerEndpoint("https://①②⑦.⓪.⓪.①/", open).ok).toBe(false);
  });
});

describe("checkCustomerEndpoint, empty credentials", () => {
  const open: EndpointPolicy = { mode: "any_public_https", hosts: [], blockedHosts: [] };

  it("refuses an @ in the authority even when the parser reports no credentials", () => {
    expect(checkCustomerEndpoint("https://@api.example.com/v1", open)).toEqual({ ok: false, errors: ["endpoint must not contain credentials"] });
    expect(checkCustomerEndpoint("https://:@api.example.com/v1", open)).toEqual({ ok: false, errors: ["endpoint must not contain credentials"] });
  });

  it("still accepts an @ in the path or the query", () => {
    expect(checkCustomerEndpoint("https://api.example.com/v1/models/a@b?x=c@d", open)).toEqual({
      ok: true,
      value: { url: "https://api.example.com/v1/models/a@b?x=c@d", host: "api.example.com" },
    });
  });
});
