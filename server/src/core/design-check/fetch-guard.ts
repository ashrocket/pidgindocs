import { DesignCheckError } from "./types";

/** Options that narrow which hosts a fetch may reach. */
export interface GuardOptions {
  /** Hosts equal to these suffixes, or below them, are refused. */
  blockedHostSuffixes?: string[];
}

/** A text response read from a public address. */
export interface GuardedText {
  /** The final URL after any redirects. */
  url: string;
  status: number;
  /** The content-type header in lower case, or "". */
  contentType: string;
  text: string;
  /** True when the body was longer than the byte cap. */
  truncated: boolean;
}

export interface FetchTextOptions extends GuardOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
  /** Replaces the global fetch, for tests. */
  fetchImpl?: typeof fetch;
}

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
  ".test",
  ".invalid",
  ".onion",
  ".home.arpa",
];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_ACCEPT = "text/html,text/css,application/json;q=0.9,*/*;q=0.5";
const DEFAULT_MAX_BYTES = 1_500_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_REDIRECTS = 5;

function refuse(message: string): never {
  throw new DesignCheckError(message, 400, "url_not_allowed");
}

/** Splits a comma-separated list into lower-case items, dropping empty ones. */
export function parseHostList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

/** Parses an address and refuses anything that is not a public https host name. */
export function checkPublicUrl(raw: string, opts: GuardOptions = {}): URL {
  if (typeof raw !== "string" || raw.length < 1 || raw.length > 2000) {
    refuse("Use an address of 1 to 2000 characters.");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    refuse("Use a full address that starts with https://.");
  }
  if (url.protocol !== "https:") refuse("Use an https address.");
  if (url.username || url.password) refuse("Remove the user name and password from the address.");
  if (url.port !== "" && url.port !== "443") refuse("Use the default https port.");

  // IP literals and single-label names are refused: they reach private networks.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((label) => label === "") || host.includes(":") || host.includes("[")) {
    refuse("Use a host name with a dot, not an IP address.");
  }
  const last = labels[labels.length - 1];
  if (/^\d+$/.test(last) || labels.some((label) => label.startsWith("0x"))) {
    refuse("Use a host name, not a numeric address.");
  }
  if (host === "localhost" || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    refuse("Use a public host name.");
  }
  for (const suffix of opts.blockedHostSuffixes ?? []) {
    const blocked = suffix.toLowerCase().replace(/^\./, "");
    if (host === blocked || host.endsWith(`.${blocked}`)) refuse("This host is not allowed here.");
  }
  return url;
}

/** Fetches a public https address as text. Redirects are followed only to addresses that pass the same checks. */
export async function fetchText(raw: string, opts: FetchTextOptions = {}): Promise<GuardedText> {
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const accept = opts.accept ?? DEFAULT_ACCEPT;
  const guard: GuardOptions = { blockedHostSuffixes: opts.blockedHostSuffixes };

  // One deadline covers every redirect hop and the body read.
  const deadline = Date.now() + timeoutMs;
  let url = checkPublicUrl(raw, guard);
  let redirects = 0;
  let response = await request(url, accept, deadline, opts.fetchImpl);
  let location = response.headers.get("Location");
  while (REDIRECT_STATUSES.has(response.status) && location) {
    void response.body?.cancel().catch(() => {});
    if (redirects >= maxRedirects) {
      throw new DesignCheckError("The address redirects too many times.", 502, "fetch_failed");
    }
    redirects++;
    url = checkPublicUrl(resolveLocation(location, url), guard);
    response = await request(url, accept, deadline, opts.fetchImpl);
    location = response.headers.get("Location");
  }

  if (response.status < 200 || response.status > 299) {
    void response.body?.cancel().catch(() => {});
    throw new DesignCheckError(`The address answered with status ${response.status}.`, 502, "fetch_failed");
  }
  const { text, truncated } = await readCapped(response, opts.maxBytes ?? DEFAULT_MAX_BYTES, deadline);
  return {
    url: url.toString(),
    status: response.status,
    contentType: (response.headers.get("content-type") ?? "").toLowerCase(),
    text,
    truncated,
  };
}

function resolveLocation(location: string, base: URL): string {
  try {
    return new URL(location, base).toString();
  } catch {
    throw new DesignCheckError("The address redirects to an invalid address.", 502, "fetch_failed");
  }
}

async function request(url: URL, accept: string, deadline: number, fetchImpl?: typeof fetch): Promise<Response> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new DesignCheckError("The address did not answer.", 504, "fetch_failed");
  const init: RequestInit = {
    method: "GET",
    redirect: "manual",
    headers: { Accept: accept, "User-Agent": "design-check/1" },
    signal: AbortSignal.timeout(remaining),
  };
  try {
    return await (fetchImpl ?? fetch)(url.toString(), init);
  } catch (err) {
    if (err instanceof DesignCheckError) throw err;
    throw new DesignCheckError("The address did not answer.", 504, "fetch_failed");
  }
}

// Stops reading at maxBytes so a large or endless body cannot exhaust the Worker's memory.
async function readCapped(
  response: Response,
  maxBytes: number,
  deadline: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await readBeforeDeadline(reader, deadline);
      if (done) break;
      const room = maxBytes - total;
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room));
        total += room;
        truncated = true;
        void reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    void reader.cancel().catch(() => {});
    throw new DesignCheckError("The address did not answer.", 504, "fetch_failed");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(bytes), truncated };
}

// Races one read against the deadline, so a stalled body ends even if the fetch ignores its abort signal.
function readBeforeDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadline: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return Promise.reject(new DesignCheckError("The address did not answer.", 504, "fetch_failed"));
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DesignCheckError("The address did not answer.", 504, "fetch_failed"));
    }, remaining);
  });
  return Promise.race([reader.read(), expired]).finally(() => clearTimeout(timer));
}
