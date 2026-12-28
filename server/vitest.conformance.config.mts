import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the PidginCore conformance tests against wrangler.conformance.toml,
// whose entry installs no edition hooks.
const CONFORMANCE_TESTS = [
  "a2ui-d1", "agent-live-chat", "apns", "app-shell", "artifact-attributes", "artifact-comments-d1", "artifact-house-style", "artifact-publication-d1", "artifact-share-invitations", "artifacts", "audio-assignments", "audio-intake", "auth-utils", "base-path",
  "batch", "builtin-styles", "chat-gchat", "chat-ingest", "commute-routes", "core-boundary", "core-utils", "cron",
  "crypto", "design-check-census-static", "design-check-color", "design-check-css-parse", "design-check-design-system", "design-check-enforce", "design-check-error-labels", "design-check-fetch-guard", "design-check-github", "design-check-judge", "design-check-page-render", "design-check-page-static", "design-check-report", "design-check-run", "design-check-values",
  "design-system", "design-systems", "design-systems-http", "diagram-zoom", "discuss", "document-audience-artifacts", "drafts",
  "enhance-anthropic", "governed-sharing-refusal", "identities", "instance-settings",
  "model-router-breaker", "model-router-config", "model-router-decision", "model-router-decision-step", "model-router-defaults", "model-router-eligibility", "model-router-endpoint", "model-router-fixed-rules", "model-router-merge", "model-router-waterfall",
  "jwks-refetch", "jwt-verify", "library-contract", "library-search", "library-security", "mcp-input", "mcp-protocol-d1", "mcp-server-info", "mcp-tool-listing-d1", "message-blocks", "microsoft365", "middleware", "no-model-ids", "oauth",
  "oauth-login", "operator-reader", "pinned-assets", "playlist", "preview", "publish-markdown", "ratelimit", "rc",
  "reader-entrypoints", "registry", "resource-sharing", "reply", "reply-isolation", "reply-liveness", "self-host", "setup-auth", "setup-page", "setup-status",
  "status-folding", "stored-html-sandbox", "theme-palette", "typeset", "viewer-preferences", "webpush", "workspace-overview",
].map((name) => `src/__tests__/${name}.test.ts`);

export default defineConfig(async () => ({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.conformance.toml" },
    miniflare: {
      d1Databases: ["MANAGED_TEST_DB"],
      bindings: { AGENT_CHAT_LOG_KEY: btoa("a".repeat(32)), TEST_MIGRATIONS: await readD1Migrations("./src/core/migrations") },
    },
  })],
  test: { include: CONFORMANCE_TESTS },
}));
