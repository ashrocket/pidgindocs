// Builds dist/extension (load it unpacked) and dist/extension.zip (Chrome Web Store and App Store Connect).
// Everything in src/ is the same for each product. Names, addresses, colors and icons come from brand/.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

process.chdir(import.meta.dirname);
const out = "dist/extension";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

rmSync("dist", { recursive: true, force: true });
mkdirSync(`${out}/vendor`, { recursive: true });
cpSync("src", out, { recursive: true });
for (const icon of readdirSync("brand").filter((file) => file.endsWith(".png"))) cpSync(`brand/${icon}`, `${out}/${icon}`);

const vendor = {
  "@mozilla/readability": ["Readability.js", "LICENSE.md"],
  turndown: ["dist/turndown.js", "LICENSE"],
  "turndown-plugin-gfm": ["dist/turndown-plugin-gfm.js", "LICENSE"],
};
for (const [name, [script, license]] of Object.entries(vendor)) {
  const short = name.split("/").pop();
  cpSync(`node_modules/${name}/${script}`, `${out}/vendor/${short}.js`);
  cpSync(`node_modules/${name}/${license}`, `${out}/vendor/${short}.LICENSE.txt`);
}

const { description, hosts, optionalHosts, safariBundleId, ...brand } = readJson("brand/brand.json");
writeFileSync(`${out}/brand.js`, `export const brand = ${JSON.stringify({ ...brand, hosts }, null, 2)};\n`);
writeFileSync(`${out}/brand.css`, `:root { --brand: ${brand.color}; }\n`);
writeJson(`${out}/manifest.json`, {
  ...readJson("src/manifest.json"),
  host_permissions: hosts,
  ...(optionalHosts.length ? { optional_host_permissions: optionalHosts } : {}),
});
for (const language of readdirSync("src/_locales")) {
  const path = `${out}/_locales/${language}/messages.json`;
  writeJson(path, { appName: { message: brand.name }, appDescription: { message: description[language] }, ...readJson(path) });
}

execFileSync("zip", ["-qr", "-X", "../extension.zip", "."], { cwd: out });
console.log(`Built ${brand.name}: ${out} and dist/extension.zip`);
