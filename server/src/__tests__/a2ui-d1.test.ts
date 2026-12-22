import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../core/push/apns", () => ({ sendPushNotification: vi.fn(async () => {}) }));
import type { Env } from "../core/types";
import { sha256Hex } from "../core/auth-utils";
import { createMessage, loadMessageBlocks, MessageBlockInputError } from "../core/messages/store";
import { handleMcp } from "../core/routes/mcp";
import { handleGetMessage, handleGetReplies } from "../core/routes/messages";
import { handlePostReply } from "../core/routes/reply";
import { A2UI_BASIC_CATALOG_ID, a2uiReplyText, prepareA2uiAction, prepareA2uiSurface } from "../core/a2ui/protocol";
import { a2uiSurfaceHtml } from "../core/a2ui/renderer";

// A2UI v1.0 surfaces in questions: an agent sends a form as an "a2ui" block,
// the page draws it, and the button's event comes back as the question's
// reply plus the A2UI action message.
const baseEnv = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const ctx = { waitUntil(promise: Promise<unknown>) { promise.catch(() => {}); }, passThroughOnException() {} } as unknown as ExecutionContext;
beforeAll(async () => { await applyD1Migrations(baseEnv.DB, baseEnv.TEST_MIGRATIONS); });

const instance = { model: "Claude", session_id: "a2ui", project: "Duva", source: "claude-code" };

function form(surfaceId = "trip_form", sendDataModel = true) {
  return [
    { version: "1.0", createSurface: { surfaceId, catalogId: A2UI_BASIC_CATALOG_ID, sendDataModel } },
    { version: "1.0", updateComponents: { surfaceId, components: [
      { id: "root", component: "Card", child: "main" },
      { id: "main", component: "Column", children: ["title", "city", "nights", "breakfast", "room", "submit"] },
      { id: "title", component: "Text", text: "## Book a stay" },
      { id: "city", component: "TextField", label: "City", value: { "@path": "/city" },
        "@checks": [{ condition: { "@call": "required", args: { value: { "@path": "/city" } } }, message: "City is required" }] },
      { id: "nights", component: "Slider", label: "Nights", min: 1, max: 14, value: { "@path": "/nights" } },
      { id: "breakfast", component: "CheckBox", label: "Breakfast", value: { "@path": "/breakfast" } },
      { id: "room", component: "ChoicePicker", label: "Room", variant: "mutuallyExclusive",
        options: [{ label: "Single", value: "single" }, { label: "Double", value: "double" }], value: { "@path": "/room" } },
      { id: "submit_label", component: "Text", text: "Book" },
      { id: "submit", component: "Button", variant: "primary", child: "submit_label",
        action: { event: { name: "book", context: { city: { "@path": "/city" }, nights: { "@path": "/nights" } } } } },
    ] } },
    { version: "1.0", updateDataModel: { surfaceId, value: { city: "", nights: 2, breakfast: false, room: ["single"] } } },
  ];
}

async function fixture() {
  const prefix = crypto.randomUUID();
  const email = `${prefix}@example.test`;
  const env = { ...baseEnv, OWNER_EMAIL: email, API_KEY: `owner-key-${prefix}` } as Env;
  const userId = `${prefix}-owner`;
  await env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(userId, email).run();
  const session = "s-" + crypto.randomUUID();
  await env.SESSIONS.put(`session:${session}`, email);
  const apiKey = "pk_" + crypto.randomUUID();
  await env.DB.prepare("INSERT INTO api_keys(key_hash,key_prefix,user_id,label) VALUES (?,?,?,'agent')")
    .bind(await sha256Hex(apiKey), apiKey.slice(0, 8), userId).run();
  const cookie = { Cookie: `session=${session}` };
  const agent = { Authorization: `Bearer ${apiKey}` };
  const ask = async (messages: unknown[] = form(), type: "question" | "message" = "question") => (await createMessage(env, {
    userId, type, title: "Where to?", body: null, instance,
    blocks: [{ type: "markdown", markdown: "Pick a city." }, { type: "a2ui", messages, summary: "A booking form: city, nights, breakfast and room." }],
  })).id;
  const reply = (body: Record<string, unknown>) => handlePostReply(new Request("https://example.test/api/reply", {
    method: "POST", headers: { ...cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) }), env);
  const getReply = async (id: string) => {
    const response = await handleMcp(new Request("https://example.test/mcp", { method: "POST", headers: { ...agent, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pidgin_get_reply", arguments: { id } } }) }), env);
    return (await response.json() as any).result.structuredContent;
  };
  return { env, userId, cookie, agent, ask, reply, getReply };
}

describe("A2UI protocol checks", () => {
  it("accepts the supported basic-catalog form and lists its events", () => {
    const surface = prepareA2uiSurface(form(), "blocks[0]");
    expect(surface).toMatchObject({ surfaceId: "trip_form", sendDataModel: true, events: [{ name: "book", componentId: "submit" }] });
  });

  it.each([
    ["a wrong version", [{ version: "0.9", createSurface: { surfaceId: "s" } }], 'with "version": "1.0"'],
    ["no createSurface first", [{ version: "1.0", updateComponents: { surfaceId: "s", components: [{ id: "root", component: "Text", text: "x" }] } }], "must be createSurface"],
    ["an unsupported component", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Video", url: "x" }] } }], 'unsupported component "Video"'],
    ["an unsupported function", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Text", text: { "@call": "now" } }] } }], 'unsupported function "now"'],
    ["a missing root", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "top", component: "Text", text: "x" }] } }], 'id": "root"'],
    ["a missing child", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Card", child: "gone" }] } }], "missing component gone"],
    ["another catalog", [{ version: "1.0", createSurface: { surfaceId: "s", catalogId: "example.com:cards" } }], "basic catalog"],
    ["a second surface", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Text", text: "x" }] } },
      { version: "1.0", updateDataModel: { surfaceId: "other", value: {} } }], 'must be "s"'],
    ["a hyphenated component id", [{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root-x", component: "Text", text: "x" }] } }], "identifier"],
  ])("refuses %s", (_, messages, error) => {
    expect(() => prepareA2uiSurface(messages, "blocks[0]")).toThrow(error);
  });

  it("accepts the card extensions and counts a close button as an event", () => {
    const messages = [{ version: "1.0", createSurface: { surfaceId: "d", components: [
      { id: "root", component: "Card", child: "pick", "@metadata": { extensions: { close_action: { event: { name: "dismiss" } } } } },
      { id: "pick", component: "ChoicePicker", options: [{ label: "A", value: "a" }], value: { "@path": "/p" },
        "@metadata": { extensions: { option_details: { a: { description: "First", recommended: true } } } } },
    ] } }];
    const surface = prepareA2uiSurface(messages, "blocks[0]");
    expect(surface.events).toEqual([{ name: "dismiss", componentId: "root" }]);
    expect(prepareA2uiAction({ name: "dismiss", sourceComponentId: "root", context: {} }, surface).action.name).toBe("dismiss");
    const bad = (extensions: unknown, component = "Text") => [{ version: "1.0", createSurface: { surfaceId: "d", components: [
      { id: "root", component, text: "x", child: "root", options: [], value: [], "@metadata": { extensions } }] } }];
    expect(() => prepareA2uiSurface(bad({ max_lines: 0 }), "b")).toThrow("max_lines");
    expect(() => prepareA2uiSurface(bad({ option_details: { a: { recommended: "yes" } } }), "b")).toThrow("option_details");
    expect(() => prepareA2uiSurface(bad({ close_action: { event: {} } }), "b")).toThrow("close_action");
  });

  it("accepts a step card and counts its Done button as an event", () => {
    const steps = [{ title: "Open the feed", description: "Go home." }, { title: "Press Comment" }];
    const card = (extensions: unknown) => [{ version: "1.0", createSurface: { surfaceId: "s", components: [
      { id: "root", component: "Card", child: "fallback", "@metadata": { extensions } },
      { id: "fallback", component: "Text", text: "1. Open the feed" }] } }];
    expect(prepareA2uiSurface(card({ steps }), "b").events).toEqual([]);
    expect(prepareA2uiSurface(card({ steps, done_action: { event: { name: "finished" } } }), "b").events)
      .toEqual([{ name: "finished", componentId: "root" }]);
    expect(() => prepareA2uiSurface(card({ steps: [steps[0]] }), "b")).toThrow("steps");
    expect(() => prepareA2uiSurface(card({ steps: [steps[0], { description: "no title" }] }), "b")).toThrow("steps[1]");
    expect(() => prepareA2uiSurface(card({ done_action: { event: { name: "finished" } } }), "b")).toThrow("done_action");
  });

  it("only accepts an action the surface defines, and stamps the server's time", () => {
    const surface = prepareA2uiSurface(form(), "surface");
    expect(() => prepareA2uiAction({ name: "delete_everything", sourceComponentId: "submit", context: {} }, surface)).toThrow("not defined");
    expect(() => prepareA2uiAction({ name: "book", sourceComponentId: "city", context: {} }, surface)).toThrow("not defined");
    const action = prepareA2uiAction({ name: "book", sourceComponentId: "submit", context: { city: "Oslo", nights: 3 }, timestamp: "1999-01-01T00:00:00Z" }, surface);
    expect(action.version).toBe("1.0");
    expect(action.action).toMatchObject({ name: "book", surfaceId: "trip_form", sourceComponentId: "submit", context: { city: "Oslo", nights: 3 } });
    expect(action.action.timestamp).not.toBe("1999-01-01T00:00:00Z");
    expect(a2uiReplyText(action)).toBe("book\ncity: Oslo\nnights: 3");
  });
});

describe("A2UI forms in questions, with actual D1 migrations", () => {
  it("stores the surface beside a markdown fallback that older clients can read", async () => {
    const f = await fixture();
    const id = await f.ask();
    const message = await f.env.DB.prepare("SELECT body FROM messages WHERE id = ?").bind(id).first<{ body: string }>();
    expect(message?.body).toBe("Pick a city.\n\nA booking form: city, nights, breakfast and room.");
    const rows = await f.env.DB.prepare("SELECT kind, markdown FROM message_blocks WHERE message_id = ? ORDER BY position").bind(id).all();
    expect(rows.results).toEqual([{ kind: "markdown", markdown: "Pick a city." }, { kind: "markdown", markdown: "A booking form: city, nights, breakfast and room." }]);

    const blocks = (await loadMessageBlocks(f.env, [id])).get(id)!;
    expect(blocks[1]).toMatchObject({ type: "a2ui", surface_id: "trip_form", summary: "A booking form: city, nights, breakfast and room.", a2ui_action: null });
    expect(blocks[1].a2ui_messages).toEqual(form());

    // The JSON API keeps block types the native apps decode, with the surface beside the fallback.
    const api = await (await handleGetMessage(new Request(`https://example.test/api/messages/${id}`, { headers: f.cookie }), f.env, id)).json() as any;
    expect(api.data.blocks[1]).toEqual({ type: "markdown", markdown: "A booking form: city, nights, breakfast and room.",
      a2ui: { surface_id: "trip_form", messages: form(), action: null } });
    expect(api.data.visual_count).toBe(1);
  });

  it("refuses event buttons outside a question and malformed surfaces", async () => {
    const f = await fixture();
    await expect(f.ask(form(), "message")).rejects.toThrow('use type "question"');
    await expect(f.ask([{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Modal" }] } }]))
      .rejects.toBeInstanceOf(MessageBlockInputError);
    // A display-only surface is fine in any message.
    const shown = await f.ask([{ version: "1.0", createSurface: { surfaceId: "s", components: [{ id: "root", component: "Text", text: "Done" }] } }], "message");
    expect(shown).toBeTruthy();
  });

  it("saves the action as the reply and returns it to the polling agent once", async () => {
    const f = await fixture();
    const id = await f.ask();
    const action = { surfaceId: "trip_form", name: "book", sourceComponentId: "submit", context: { city: "Oslo", nights: 3 } };
    const dataModel = { city: "Oslo", nights: 3, breakfast: true, room: ["double"] };

    expect((await f.reply({ message_id: id, a2ui_action: { ...action, name: "other" } })).status).toBe(400);
    expect((await f.reply({ message_id: id, a2ui_action: { ...action, surfaceId: "nope" } })).status).toBe(400);
    expect((await f.getReply(id)).replied).toBe(false);

    const response = await f.reply({ message_id: id, a2ui_action: action, a2ui_data_model: dataModel });
    expect(response.status).toBe(200);

    const polled = await f.getReply(id);
    expect(polled).toMatchObject({ replied: true, reply: "book\ncity: Oslo\nnights: 3", replied_via: "web_cookie",
      a2ui_action: { version: "1.0", action: { name: "book", surfaceId: "trip_form", sourceComponentId: "submit", context: { city: "Oslo", nights: 3 } } },
      a2ui_data_model: dataModel });
    expect(typeof polled.a2ui_action.action.timestamp).toBe("string");

    const rest = await (await handleGetReplies(new Request(`https://example.test/api/replies/${id}`, { headers: f.agent }), f.env, id, ctx)).json() as any;
    expect(rest.data).toMatchObject({ replied: true, a2ui_action: polled.a2ui_action, a2ui_data_model: dataModel });

    // A second response changes nothing: the first reply stands.
    expect((await f.reply({ message_id: id, a2ui_action: { ...action, context: { city: "Rome" } } })).status).toBe(200);
    expect((await f.getReply(id)).a2ui_action.action.context.city).toBe("Oslo");
  });

  it("keeps the data model from the agent unless the surface asked for it, and stops after a typed reply", async () => {
    const f = await fixture();
    const quiet = await f.ask(form("quiet_form", false));
    expect((await f.reply({ message_id: quiet, a2ui_action: { surfaceId: "quiet_form", name: "book", sourceComponentId: "submit", context: {}, userMessage: "Booked Oslo" },
      a2ui_data_model: { city: "Oslo" } })).status).toBe(200);
    const polled = await f.getReply(quiet);
    expect(polled.reply).toBe("Booked Oslo");
    expect(polled.a2ui_data_model).toBeUndefined();

    const typed = await f.ask();
    expect((await f.reply({ message_id: typed, reply: "Oslo, three nights" })).status).toBe(200);
    expect((await f.reply({ message_id: typed, a2ui_action: { surfaceId: "trip_form", name: "book", sourceComponentId: "submit", context: {} } })).status).toBe(200);
    const after = await f.getReply(typed);
    expect(after.reply).toBe("Oslo, three nights");
    expect(after.a2ui_action).toBeUndefined();
  });

  it("embeds the surface so agent text cannot close the script element", () => {
    const sneaky = form();
    (sneaky[1] as any).updateComponents.components[2].text = "</script><img src=x onerror=alert(1)>";
    const html = a2uiSurfaceHtml({ surfaceId: "trip_form", messages: sneaky, answered: false, acted: false }, "m1", "<b>summary</b>");
    expect(html).toContain('data-a2ui-surface="trip_form" data-a2ui-message="m1"');
    expect(html).not.toContain("</script><img");
    expect(html).toContain("\\u003c/script>\\u003cimg");
    expect(html).toContain("&lt;b&gt;summary&lt;/b&gt;");
    expect(a2uiSurfaceHtml({ surfaceId: "s", messages: [], answered: true, acted: false }, null, "x")).not.toContain("data-a2ui-message");
  });
});
