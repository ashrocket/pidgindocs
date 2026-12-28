// Turns what a person types into the address of their workspace.

/**
 * Accepts a link inside the workspace, its MCP address, or (when the product has its own domain) just a name:
 * "acme" is https://acme.<domain> and "<domain>/alex" is https://<domain>/alex. Returns null when it is not an address.
 */
export function workspaceBase(text, domain = "") {
  const value = text.trim();
  if (domain && /^[a-z0-9-]+$/i.test(value)) return `https://${value.toLowerCase()}.${domain}`;
  let url;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    return null;
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !local) || url.username || url.password) return null;
  if (url.hostname === domain) {
    const name = url.pathname.split("/")[1];
    return name && name !== "mcp" ? `${url.origin}/${name}` : null;
  }
  return url.origin + (/^(.*)\/mcp\/?$/.exec(url.pathname)?.[1] ?? "");
}

/** The short name shown in the popup: "acme.example.com" or "example.com/alex". */
export const workspaceName = (base) => base.replace(/^https?:\/\//, "");

/** The host permissions a workspace needs. A product's own hosts are listed in the manifest. */
export function workspaceHosts(base, brand) {
  const { hostname, protocol } = new URL(base);
  const own = brand.hosts.some((pattern) => {
    const host = pattern.split("/")[2];
    return host.startsWith("*.") ? hostname.endsWith(host.slice(1)) : hostname === host;
  });
  return own ? brand.hosts : [`${protocol}//${hostname}/*`];
}
