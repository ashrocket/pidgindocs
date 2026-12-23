// A2UI (Agent-to-User Interface) v1.0: https://a2ui.org/specification/v1.0-a2ui/
//
// An agent describes a small interface (a form, a choice, a confirmation) as
// JSON messages. Rust checks the messages (server/rust/src/a2ui.rs) and the
// page draws them with first-party controls (renderer.ts); no agent HTML or
// script runs. A button's event action comes back as the A2UI renderer-to-agent
// `action` message, saved as the reply to the question that carried the surface.
//
// Supported: createSurface, updateComponents and updateDataModel, the basic
// catalog's Text, Row, Column, List, Card, Divider, Button, TextField,
// CheckBox, ChoicePicker, DateTimeInput and Slider, and the functions required,
// regex, length, numeric, email, and, or, not, formatString and openUrl.
// Anything else is refused at send time with a clear error, so an agent learns
// what this renderer can draw.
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

import * as rust from "../wasm";

export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export const MAX_A2UI_BLOCKS = 4;

export class A2uiInputError extends Error {}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export interface PreparedA2uiSurface {
  surfaceId: string;
  /** The agent's messages, unchanged, in order. */
  messages: JsonObject[];
  /** Event names a button on this surface can send, with the button's id. */
  events: { name: string; componentId: string }[];
  sendDataModel: boolean;
}

export interface A2uiActionMessage {
  version: "1.0";
  action: {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    timestamp: string;
    context: JsonObject;
    userMessage?: string;
  };
}

/** Runs a check. Rust throws the text of a refusal, which becomes an A2uiInputError here. */
function checked<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    throw typeof error === "string" ? new A2uiInputError(error) : error;
  }
}

/**
 * Checks one surface's A2UI messages. All messages must name the same surface,
 * and the first one creates it. Returns the messages unchanged.
 */
export function prepareA2uiSurface(input: unknown, where: string): PreparedA2uiSurface {
  return { ...checked(() => rust.checkA2uiSurface(input, where)), messages: input as JsonObject[] };
}

/**
 * Checks an action the page sends back for a stored surface and returns the
 * A2UI renderer-to-agent message saved for the agent. The timestamp is the
 * server's.
 */
export function prepareA2uiAction(raw: unknown, surface: PreparedA2uiSurface): A2uiActionMessage {
  return checked(() => rust.prepareA2uiAction(raw, surface.surfaceId, surface.events));
}

/** The data model the page sends with an action: an object, size-capped. */
export function prepareA2uiDataModel(raw: unknown): JsonObject | null {
  if (raw === undefined || raw === null) return null;
  checked(() => rust.checkA2uiDataModel(raw));
  return raw as JsonObject;
}

/** Plain text for the saved reply, so every reader of `reply` sees the answer. */
export const a2uiReplyText = (message: A2uiActionMessage): string => rust.a2uiReplyText(message);
