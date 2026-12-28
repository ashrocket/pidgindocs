// A2UI (Agent-to-User Interface) v1.0: https://a2ui.org/specification/v1.0-a2ui/
//
// An agent describes a small interface (a form, a choice, a confirmation) as
// JSON messages. This deployment checks the messages here and the page draws
// them with first-party controls (renderer.ts); no agent HTML or script runs.
// A button's event action comes back as the A2UI renderer-to-agent `action`
// message, saved as the reply to the question that carried the surface.
//
// Supported: createSurface, updateComponents and updateDataModel, the basic
// catalog's Text, Row, Column, List, Card, Divider, Button, TextField,
// CheckBox, ChoicePicker, DateTimeInput and Slider, and the catalog functions
// in SUPPORTED_FUNCTIONS. Anything else is refused at send time with a clear
// error, so an agent learns what this renderer can draw.
//
// Four optional component extensions, in the spec's `@metadata.extensions`
// (renderers that do not know them ignore them):
//   Text:         { "max_lines": 3 } shows that many lines with "Read more".
//   ChoicePicker: { "option_details": { "<value>": { "description": "...", "recommended": true } } }
//   Card:         { "close_action": { "event": { "name": "dismiss" } } } draws a close button
//                 that sends that event, like a Button's action.
//   Card:         { "steps": [{ "title": "...", "description": "..." }, ...],
//                   "done_action": { "event": { "name": "finished" } } } draws a step card:
//                 numbered steps, one shown at a time, with "View all steps" and "Next".
//                 On the last step "Next" becomes "Done" and sends done_action, if set.
//                 The card's child stays the fallback for renderers without the extension.

export const A2UI_VERSION = "1.0";
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export const MAX_A2UI_BLOCKS = 4;
export const MAX_A2UI_STEPS = 12;
export const MAX_A2UI_JSON_BYTES = 64_000;
export const MAX_A2UI_COMPONENTS = 200;
export const MAX_A2UI_ACTION_BYTES = 16_000;
export const MAX_A2UI_DATA_MODEL_BYTES = 32_000;

export const SUPPORTED_COMPONENTS = [
  "Text", "Row", "Column", "List", "Card", "Divider",
  "Button", "TextField", "CheckBox", "ChoicePicker", "DateTimeInput", "Slider",
] as const;

export const SUPPORTED_FUNCTIONS = [
  "required", "regex", "length", "numeric", "email", "and", "or", "not", "formatString", "openUrl",
] as const;

const MESSAGE_TYPES = ["createSurface", "updateComponents", "updateDataModel"] as const;
// UAX #31 identifiers, as the spec requires for component ids.
const COMPONENT_ID = /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}]*$/u;
const SURFACE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export class A2uiInputError extends Error {}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export interface A2uiComponent extends JsonObject {
  id: string;
  component: string;
}

export interface PreparedA2uiSurface {
  surfaceId: string;
  /** The agent's messages, unchanged, in order. */
  messages: JsonObject[];
  /** Event names a button on this surface can send, with the button's id. */
  events: { name: string; componentId: string }[];
  sendDataModel: boolean;
}

export interface A2uiActionMessage {
  version: typeof A2UI_VERSION;
  action: {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    timestamp: string;
    context: JsonObject;
    userMessage?: string;
  };
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/** Walks a value and checks every `@call` names a function this renderer has. */
function checkFunctions(value: unknown, where: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkFunctions(item, `${where}[${index}]`));
    return;
  }
  if (!isObject(value)) return;
  if ("@call" in value) {
    const name = value["@call"];
    if (typeof name !== "string" || !(SUPPORTED_FUNCTIONS as readonly string[]).includes(name)) {
      throw new A2uiInputError(
        `${where} calls unsupported function ${JSON.stringify(name)}; supported: ${SUPPORTED_FUNCTIONS.join(", ")}`
      );
    }
    if (value.args !== undefined && !isObject(value.args)) {
      throw new A2uiInputError(`${where}.args must be an object`);
    }
  }
  for (const [key, item] of Object.entries(value)) checkFunctions(item, `${where}.${key}`);
}

function validAction(action: unknown): boolean {
  return isObject(action) && (
    (isObject(action.event) && typeof action.event.name === "string" && action.event.name.trim() !== "")
    || (isObject(action.functionCall) && action.functionCall["@call"] === "openUrl")
  );
}

/** The component's `@metadata.extensions`, or an empty object. */
export function componentExtensions(component: JsonObject): JsonObject {
  const metadata = component["@metadata"];
  return isObject(metadata) && isObject(metadata.extensions) ? metadata.extensions : {};
}

function checkExtensions(raw: JsonObject, where: string): void {
  const ext = componentExtensions(raw);
  const at = `${where} (${raw.id})["@metadata"].extensions`;
  if (ext.max_lines !== undefined && !(Number.isInteger(ext.max_lines) && (ext.max_lines as number) >= 1 && (ext.max_lines as number) <= 50)) {
    throw new A2uiInputError(`${at}.max_lines must be a whole number from 1 to 50`);
  }
  if (ext.option_details !== undefined) {
    if (!isObject(ext.option_details)) throw new A2uiInputError(`${at}.option_details must be an object keyed by option value`);
    for (const [value, detail] of Object.entries(ext.option_details)) {
      if (!isObject(detail) || (detail.description !== undefined && typeof detail.description !== "string")
        || (detail.recommended !== undefined && typeof detail.recommended !== "boolean")) {
        throw new A2uiInputError(`${at}.option_details["${value}"] must be {"description": string, "recommended": boolean}`);
      }
    }
  }
  if (ext.close_action !== undefined && !validAction(ext.close_action)) {
    throw new A2uiInputError(`${at}.close_action must be {"event":{"name":...}} or an openUrl functionCall`);
  }
  if (ext.steps !== undefined) {
    if (!Array.isArray(ext.steps) || ext.steps.length < 2 || ext.steps.length > MAX_A2UI_STEPS) {
      throw new A2uiInputError(`${at}.steps must be a list of 2 to ${MAX_A2UI_STEPS} steps`);
    }
    ext.steps.forEach((step, index) => {
      if (!isObject(step) || typeof step.title !== "string" || step.title.trim() === ""
        || (step.description !== undefined && typeof step.description !== "string")) {
        throw new A2uiInputError(`${at}.steps[${index}] must be {"title": string, "description": string}`);
      }
    });
  }
  if (ext.done_action !== undefined && (ext.steps === undefined || !validAction(ext.done_action))) {
    throw new A2uiInputError(`${at}.done_action needs steps and must be {"event":{"name":...}} or an openUrl functionCall`);
  }
}

function checkComponent(raw: unknown, where: string): A2uiComponent {
  if (!isObject(raw)) throw new A2uiInputError(`${where} must be an object`);
  if (typeof raw.id !== "string" || !COMPONENT_ID.test(raw.id)) {
    throw new A2uiInputError(`${where}.id must be an identifier such as "email_field"`);
  }
  const type = raw.component;
  if (typeof type !== "string" || !(SUPPORTED_COMPONENTS as readonly string[]).includes(type)) {
    throw new A2uiInputError(
      `${where} (${raw.id}) uses unsupported component ${JSON.stringify(type)}; supported: ${SUPPORTED_COMPONENTS.join(", ")}`
    );
  }
  if (raw["@catalogId"] !== undefined && raw["@catalogId"] !== A2UI_BASIC_CATALOG_ID) {
    throw new A2uiInputError(`${where} (${raw.id}) must use the basic catalog`);
  }
  if (raw.action !== undefined && !validAction(raw.action)) {
    throw new A2uiInputError(`${where} (${raw.id}).action must be {"event":{"name":...}} or an openUrl functionCall`);
  }
  checkExtensions(raw, where);
  checkFunctions(raw, where);
  return raw as A2uiComponent;
}

function childIds(component: A2uiComponent): string[] {
  const ids: string[] = [];
  if (typeof component.child === "string") ids.push(component.child);
  const children = component.children;
  if (Array.isArray(children)) {
    for (const id of children) if (typeof id === "string") ids.push(id);
  } else if (isObject(children) && typeof children.componentId === "string") {
    ids.push(children.componentId);
  }
  return ids;
}

/**
 * Checks one surface's A2UI messages. All messages must name the same surface,
 * and the first one creates it. Returns the messages unchanged.
 */
export function prepareA2uiSurface(input: unknown, where: string): PreparedA2uiSurface {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) {
    throw new A2uiInputError(`${where}.messages must hold 1-20 A2UI messages`);
  }
  if (jsonBytes(input) > MAX_A2UI_JSON_BYTES) {
    throw new A2uiInputError(`${where}.messages must be at most ${MAX_A2UI_JSON_BYTES} bytes of JSON`);
  }
  const components = new Map<string, A2uiComponent>();
  let surfaceId = "";
  let sendDataModel = false;

  input.forEach((message, index) => {
    const at = `${where}.messages[${index}]`;
    if (!isObject(message) || message.version !== A2UI_VERSION) {
      throw new A2uiInputError(`${at} must be an object with "version": "${A2UI_VERSION}"`);
    }
    const types = Object.keys(message).filter((key) => key !== "version");
    const type = types[0] as (typeof MESSAGE_TYPES)[number];
    if (types.length !== 1 || !MESSAGE_TYPES.includes(type)) {
      throw new A2uiInputError(`${at} must hold exactly one of ${MESSAGE_TYPES.join(", ")}`);
    }
    if (index === 0 && type !== "createSurface") {
      throw new A2uiInputError(`${at} must be createSurface`);
    }
    if (index > 0 && type === "createSurface") {
      throw new A2uiInputError(`${at}: a block holds one surface, so only its first message is createSurface`);
    }
    const body = message[type];
    if (!isObject(body) || typeof body.surfaceId !== "string" || !SURFACE_ID.test(body.surfaceId)) {
      throw new A2uiInputError(`${at}.${type}.surfaceId must be 1-100 letters, digits, "-" or "_"`);
    }
    if (index === 0) surfaceId = body.surfaceId;
    else if (body.surfaceId !== surfaceId) {
      throw new A2uiInputError(`${at}.${type}.surfaceId must be "${surfaceId}", the surface this block created`);
    }

    if (type === "createSurface") {
      if (body.catalogId !== undefined && body.catalogId !== A2UI_BASIC_CATALOG_ID) {
        throw new A2uiInputError(`${at}.createSurface.catalogId must be the basic catalog, ${A2UI_BASIC_CATALOG_ID}`);
      }
      if (body.sendDataModel !== undefined && typeof body.sendDataModel !== "boolean") {
        throw new A2uiInputError(`${at}.createSurface.sendDataModel must be a boolean`);
      }
      if (body.dataModel !== undefined && !isObject(body.dataModel)) {
        throw new A2uiInputError(`${at}.createSurface.dataModel must be an object`);
      }
      sendDataModel = body.sendDataModel === true;
    }
    if (type === "updateDataModel" && body.path !== undefined && (typeof body.path !== "string" || !/^(\/|$)/.test(body.path))) {
      throw new A2uiInputError(`${at}.updateDataModel.path must be a JSON Pointer such as "/user/name"`);
    }
    if (type === "createSurface" || type === "updateComponents") {
      const list = body.components;
      if (list === undefined && type === "createSurface") return;
      if (!Array.isArray(list) || list.length < 1) {
        throw new A2uiInputError(`${at}.${type}.components must be a non-empty array`);
      }
      list.forEach((raw, position) => {
        const component = checkComponent(raw, `${at}.${type}.components[${position}]`);
        components.set(component.id, component);
      });
    }
  });

  if (components.size > MAX_A2UI_COMPONENTS) {
    throw new A2uiInputError(`${where} may define at most ${MAX_A2UI_COMPONENTS} components`);
  }
  if (!components.has("root")) {
    throw new A2uiInputError(`${where} must define a component with "id": "root"`);
  }
  for (const component of components.values()) {
    for (const id of childIds(component)) {
      if (!components.has(id)) {
        throw new A2uiInputError(`${where}: component ${component.id} refers to missing component ${id}`);
      }
    }
  }

  const events: PreparedA2uiSurface["events"] = [];
  for (const component of components.values()) {
    // A Button's action, or a Card's close button or step card's Done button (extensions).
    const ext = componentExtensions(component);
    for (const action of [component.action, ext.close_action, ext.done_action]) {
      const event = isObject(action) && isObject(action.event) ? action.event : null;
      if (event && typeof event.name === "string") events.push({ name: event.name, componentId: component.id });
    }
  }
  return { surfaceId, messages: input as JsonObject[], events, sendDataModel };
}

/**
 * Checks an action the page sends back for a stored surface and returns the
 * A2UI renderer-to-agent message saved for the agent. The timestamp is the
 * server's.
 */
export function prepareA2uiAction(raw: unknown, surface: PreparedA2uiSurface): A2uiActionMessage {
  if (!isObject(raw)) throw new A2uiInputError('"a2ui_action" must be an object');
  if (jsonBytes(raw) > MAX_A2UI_ACTION_BYTES) {
    throw new A2uiInputError(`"a2ui_action" must be at most ${MAX_A2UI_ACTION_BYTES} bytes of JSON`);
  }
  const { name, sourceComponentId, context, userMessage } = raw;
  if (!surface.events.some((event) => event.name === name && event.componentId === sourceComponentId)) {
    throw new A2uiInputError("this action is not defined on the surface");
  }
  if (context !== undefined && !isObject(context)) throw new A2uiInputError('"a2ui_action.context" must be an object');
  if (userMessage !== undefined && (typeof userMessage !== "string" || userMessage.length > 2_000)) {
    throw new A2uiInputError('"a2ui_action.userMessage" must be a string of at most 2000 characters');
  }
  return {
    version: A2UI_VERSION,
    action: {
      name: name as string,
      surfaceId: surface.surfaceId,
      sourceComponentId: sourceComponentId as string,
      timestamp: new Date().toISOString(),
      context: (context ?? {}) as JsonObject,
      ...(userMessage ? { userMessage: userMessage as string } : {}),
    },
  };
}

/** The data model the page sends with an action: an object, size-capped. */
export function prepareA2uiDataModel(raw: unknown): JsonObject | null {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) throw new A2uiInputError('"a2ui_data_model" must be an object');
  if (jsonBytes(raw) > MAX_A2UI_DATA_MODEL_BYTES) {
    throw new A2uiInputError(`"a2ui_data_model" must be at most ${MAX_A2UI_DATA_MODEL_BYTES} bytes of JSON`);
  }
  return raw;
}

/** Plain text for the saved reply, so every reader of `reply` sees the answer. */
export function a2uiReplyText(message: A2uiActionMessage): string {
  const { action } = message;
  if (action.userMessage) return action.userMessage;
  const lines = Object.entries(action.context).map(([key, value]) =>
    `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`
  );
  return [action.name, ...lines].join("\n").slice(0, 10_000);
}
