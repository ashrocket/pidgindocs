import { afterEach, describe, expect, it } from "vitest";

import { installEditionHooks, editionProductIdentity } from "../core/edition-hooks";
import { mcpServerInfo } from "../core/routes/mcp";

const env = { BASE_PATH: "", WORKER_URL: "https://docs.example.test" };

describe("MCP serverInfo", () => {
  afterEach(() => installEditionHooks({}));

  it("names the server and shows the product name, with no icon by default", () => {
    const info = mcpServerInfo(env);
    expect(info).toMatchObject({ name: "pidgin", title: "Pidgin" });
    expect(info.icons).toBeUndefined();
  });

  it("gives the edition's icon as an absolute URL under the base path", () => {
    const identity = editionProductIdentity();
    installEditionHooks({ productIdentity: () => ({ ...identity, name: "Acme", iconPath: "/assets/icon.png?v=2" }) });
    expect(mcpServerInfo({ BASE_PATH: "/alice", WORKER_URL: "https://acme.example.test/alice" })).toMatchObject({
      title: "Acme",
      icons: [{ src: "https://acme.example.test/alice/assets/icon.png?v=2" }],
    });
  });
});
