import { describe, expect, it } from "vitest";
import { resourceSharingControl } from "../core/web/resource-sharing";

const team = { id: "team-a", name: "Team A" };
const url = "https://edition.example.test/access?team=team-a";
const governed = (accessControlsUrl: string | null) => ({ governedTeams: new Set(["team-a"]), accessControlsUrl });

describe("resourceSharingControl for governed teams", () => {
  it("renders Manage access in place of Publish to team when the edition gives a URL", () => {
    const html = resourceSharingControl("document", "doc-1", "private", "team-a", [team], governed(url));
    expect(html).toContain(`<a href="https://edition.example.test/access?team=team-a">Manage access</a>`);
    expect(html).not.toContain("Publish to team");
    expect(html).not.toContain("data-resource-sharing");
  });

  it("escapes the hook URL in the href", () => {
    const html = resourceSharingControl("document", "doc-1", "private", null, [team],
      governed(`https://edition.example.test/a?x="><script>`));
    expect(html).toContain(`href="https://edition.example.test/a?x=&quot;&gt;&lt;script&gt;"`);
    expect(html).not.toContain("<script>");
  });

  it("renders the note when the edition gives no URL", () => {
    const html = resourceSharingControl("document", "doc-1", "private", "team-a", [team], governed(null));
    expect(html).toContain("Access is managed in your team's Access controls.");
    expect(html).not.toContain("Publish to team");
    expect(html).not.toContain("<a ");
  });

  it("uses the only listed team when the item has no team of its own", () => {
    const html = resourceSharingControl("document", "doc-1", "private", null, [team], governed(url));
    expect(html).toContain("Manage access");
    expect(html).not.toContain("Publish to team");
  });

  it("keeps Make private on a shared governed item", () => {
    const html = resourceSharingControl("document", "doc-1", "shared", "team-a", [team], governed(url));
    expect(html).toContain("Make private");
    expect(html).not.toContain("Manage access");
  });
});

describe("resourceSharingControl for non-governed teams", () => {
  it("keeps Publish to team unchanged with the default access", () => {
    const html = resourceSharingControl("document", "doc-1", "private", "team-a", [team]);
    expect(html).toContain(`data-resource-sharing="shared"`);
    expect(html).toContain(`data-resource-team="team-a"`);
    expect(html).toContain("Publish to team");
    expect(html).not.toContain("Manage access");
  });

  it("keeps Publish to team when another team is governed", () => {
    const html = resourceSharingControl("document", "doc-1", "private", "team-b", [team], governed(url));
    expect(html).toContain("Publish to team");
    expect(html).not.toContain("Manage access");
  });
});
