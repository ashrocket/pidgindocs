import type { Env } from "../types";
import {
  A2uiInputError,
  a2uiReplyText,
  prepareA2uiAction,
  prepareA2uiDataModel,
  prepareA2uiSurface,
} from "./protocol";

export interface A2uiReply {
  /** Plain text saved in messages.reply. */
  text: string;
  /** Saves the action on its surface. Runs before the reply's UPDATE, under the same guard. */
  statement: D1PreparedStatement;
}

/**
 * Checks an A2UI action sent as a question's reply and prepares its write.
 * `guard` is the reply's own condition (the question is readable and has no
 * reply yet), so the action lands only when the reply does.
 * Throws A2uiInputError for a refused action.
 */
export async function prepareA2uiReply(
  env: Env,
  messageId: string,
  rawAction: unknown,
  rawDataModel: unknown,
  guard: { sql: string; binds: unknown[] }
): Promise<A2uiReply> {
  const surfaceId = typeof rawAction === "object" && rawAction !== null ? (rawAction as { surfaceId?: unknown }).surfaceId : undefined;
  if (typeof surfaceId !== "string") throw new A2uiInputError('"a2ui_action.surfaceId" is required');
  const row = await env.DB.prepare(
    `SELECT s.messages, m.type FROM message_a2ui_surfaces s JOIN messages m ON m.id = s.message_id
     WHERE s.message_id = ? AND s.surface_id = ?`
  ).bind(messageId, surfaceId).first<{ messages: string; type: string }>();
  if (!row) throw new A2uiInputError("surface not found on this message");
  if (row.type !== "question") throw new A2uiInputError("only questions accept A2UI responses");

  const surface = prepareA2uiSurface(JSON.parse(row.messages), "surface");
  const action = prepareA2uiAction(rawAction, surface);
  const dataModel = prepareA2uiDataModel(rawDataModel);
  return {
    text: a2uiReplyText(action),
    statement: env.DB.prepare(
      `UPDATE message_a2ui_surfaces SET action = ?, data_model = ?, acted_at = datetime('now')
       WHERE message_id = ? AND surface_id = ? AND action IS NULL
         AND EXISTS (SELECT 1 FROM messages WHERE ${guard.sql})`
    ).bind(JSON.stringify(action), dataModel ? JSON.stringify(dataModel) : null, messageId, surfaceId, ...guard.binds),
  };
}

/**
 * The A2UI response saved for a question, for the polling agent. The data
 * model is included only when the surface asked for it (sendDataModel).
 */
export async function loadA2uiResponse(
  env: Env,
  messageId: string
): Promise<{ a2ui_action: unknown; a2ui_data_model?: unknown } | null> {
  const row = await env.DB.prepare(
    `SELECT action, data_model, send_data_model FROM message_a2ui_surfaces
     WHERE message_id = ? AND action IS NOT NULL ORDER BY acted_at, position LIMIT 1`
  ).bind(messageId).first<{ action: string; data_model: string | null; send_data_model: number }>();
  if (!row) return null;
  return {
    a2ui_action: JSON.parse(row.action),
    ...(row.send_data_model === 1 && row.data_model ? { a2ui_data_model: JSON.parse(row.data_model) } : {}),
  };
}
