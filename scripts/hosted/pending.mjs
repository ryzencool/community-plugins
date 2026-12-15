#!/usr/bin/env node
// The hosted plugins to release: those whose hosted/<id>/manifest.json
// version is newer than the one plugins.json lists (or that it doesn't list
// yet) and that are certified. One id a line.
//   node scripts/hosted/pending.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { ID } from "./lib.mjs";

const plugins = JSON.parse(readFileSync("plugins.json", "utf8"));
const listed = new Map(plugins.map((p) => [p.id, p]));
if (!existsSync("hosted")) process.exit(0);
for (const id of readdirSync("hosted").sort()) {
  if (!ID.test(id) || !existsSync(`hosted/${id}/manifest.json`)) continue;
  const { version } = JSON.parse(readFileSync(`hosted/${id}/manifest.json`, "utf8"));
  const entry = listed.get(id);
  if (entry?.repo) {
    console.error(`::warning::hosted/${id} is listed from its own repo: skipped`);
    continue;
  }
  if (entry?.hosted?.version === version) continue;
  if (!existsSync(`certs/${id}.cert`)) {
    console.error(`::notice::hosted/${id} ${version} waits for certs/${id}.cert (a maintainer's approval)`);
    continue;
  }
  console.log(id);
}
