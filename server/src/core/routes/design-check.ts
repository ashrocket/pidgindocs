import { allowsCredentialWrite, BodyTooLargeError, boundedText } from "../bounded-body";
import { designCheckConfig, runDesignCheck } from "../design-check/run";
import { DesignCheckError } from "../design-check/types";
import { resolveCallerUserId, unauthorized } from "../middleware";
import type { Env } from "../types";
import { json } from "../utils";

const MAX_BODY_BYTES = 8_000;
const INVALID_BODY = "Send JSON with design_system and subject.";

function badRequest(): Response {
  return json({ ok: false, error: INVALID_BODY, code: "invalid_request" }, 400);
}

/** GET reports the deployment's design check settings. POST runs a check for the signed-in caller. */
export async function handleDesignCheck(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const userId = await resolveCallerUserId(request, env);
  if (!userId) return unauthorized();
  if (request.method === "GET") {
    const config = designCheckConfig(env);
    return json({
      ok: true,
      data: {
        enabled: config.enabled,
        default_design_system: config.defaultDesignSystem,
        browser: config.browser,
        ai: config.ai,
        github: config.github,
      },
    });
  }
  if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
  if (!allowsCredentialWrite(request)) return json({ ok: false, error: "invalid origin" }, 403);

  let text: string;
  try {
    text = await boundedText(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return json({ ok: false, error: "The request is too large.", code: "invalid_request" }, 413);
    }
    return badRequest();
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return badRequest();
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return badRequest();
  const { subject, design_system: designSystemField } = body as { subject?: unknown; design_system?: unknown };
  if (typeof subject !== "string") return badRequest();
  if (designSystemField !== undefined && typeof designSystemField !== "string") return badRequest();
  const designSystem = typeof designSystemField === "string" ? designSystemField : "";

  try {
    // A check must never fetch this deployment itself.
    const deps = { extraBlockedHosts: [new URL(request.url).hostname] };
    const report = await runDesignCheck(env, userId, { designSystem, subject }, deps, ctx);
    return json({ ok: true, data: report });
  } catch (error) {
    if (error instanceof DesignCheckError) {
      return json({ ok: false, error: error.message, code: error.code }, error.status);
    }
    console.error("design-check failed", error instanceof Error ? error.message : "error");
    return json({ ok: false, error: "The design check failed.", code: "failed" }, 500);
  }
}
