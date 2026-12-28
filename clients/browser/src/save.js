// What each kind of save sends to the server.

export const CAPTURE_FILES = ["vendor/readability.js", "vendor/turndown.js", "vendor/turndown-plugin-gfm.js", "capture.js"];

/** Reads the title, text and selection of a tab. The person's click on the extension allows it (activeTab). */
export async function capturePage(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, files: CAPTURE_FILES });
  return result;
}

/**
 * The tool call for one save. `kind` is "page", "selection" or "link"; a link becomes an inbox message, the
 * others become a document. Without a project only the person who saves it can read it.
 */
export function saveCall({ kind, title, url, note, text, project }) {
  const place = project ? { team_id: project.teamId, project_id: project.id } : {};
  if (kind === "link") {
    return { tool: "send_message", args: { title, body: [note, url].filter(Boolean).join("\n\n"), source_url: url, ...place } };
  }
  const markdown = [note, `<${url}>`, "---", text].filter(Boolean).join("\n\n");
  return { tool: "publish_document", args: { title, markdown, sharing: project ? "shared" : "private", ...place } };
}
