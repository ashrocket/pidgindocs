// The one place that loads @cloudflare/puppeteer. It is plain JavaScript on purpose: the package's
// type declarations pull in @types/node, which changes the global timer types of the whole Worker
// project. TypeScript reads browser-launch.d.ts instead and never opens the package.
// The import is dynamic, so a deployment without the Browser Rendering binding never loads the library.
export async function launchBrowser(binding) {
  const { default: puppeteer } = await import("@cloudflare/puppeteer");
  return puppeteer.launch(binding);
}
