#!/usr/bin/env node
// Writes hosted plugin <id>'s entry in plugins.json from hosted/<id>/ and
// the version just released: name and description in English, author,
// platforms and icon as its manifest says, `hosted: {version, owner}` (the
// owner kept once set: the GitHub account whose pull requests update it).
//   node scripts/hosted/entry.mjs <id> --version <v> [--owner <login>]
import { readFileSync, writeFileSync } from "node:fs";
import { englishName, englishText, ID, readTree, VERSION } from "./lib.mjs";

const args = process.argv.slice(2);
const id = args[0];
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const version = opt("--version");
if (!ID.test(id ?? "") || !VERSION.test(version ?? "")) {
  console.error("usage: entry.mjs <id> --version <v> [--owner <login>]");
  process.exit(2);
}
const files = readTree(`hosted/${id}`);
const m = JSON.parse(readFileSync(`hosted/${id}/manifest.json`, "utf8"));
const plugins = JSON.parse(readFileSync("plugins.json", "utf8"));
const at = plugins.findIndex((p) => p.id === id);
if (at >= 0 && plugins[at].repo) {
  console.error(`${id} is listed from its own repo (${plugins[at].repo}): not a hosted plugin`);
  process.exit(1);
}
const owner = plugins[at]?.hosted?.owner || opt("--owner") || "";
if (!owner) {
  console.error(`${id}: no owner (pass --owner, the GitHub account that submitted it)`);
  process.exit(1);
}
const entry = {
  id,
  name: englishName(m, files),
  author: m.author ?? owner,
  description: englishText(m.description, files) ?? "",
  hosted: { version, owner },
};
if (Array.isArray(m.platforms) && m.platforms.length) entry.platforms = m.platforms;
if (typeof m.icon === "string" && m.icon) entry.icon = m.icon;
if (at >= 0) plugins[at] = entry;
else plugins.push(entry);
writeFileSync("plugins.json", JSON.stringify(plugins, null, 2) + "\n");
console.log(`plugins.json: ${id} ${version}`);
