#!/usr/bin/env node
// The hosted plugins to release: those whose hosted/<id>/manifest.json
// version is newer than the one plugins.json lists (or that it doesn't list
// yet). Merged into main = approved (a first version or new permissions
// only by a maintainer: scripts/hosted/review.mjs). Never an id released
// from its own repo (lib.mjs `independent`). One id a line.
//   node scripts/hosted/pending.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { ID, independent } from "./lib.mjs";

const plugins = JSON.parse(readFileSync("plugins.json", "utf8"));
const listed = new Map(plugins.map((p) => [p.id, p]));
if (!existsSync("hosted")) process.exit(0);
if (!existsSync("certs/hosted.cert")) {
  console.error("::error::no certs/hosted.cert: the registry's release key is not certified (scripts/hosted/setup.sh)");
  process.exit(1);
}
for (const id of readdirSync("hosted").sort()) {
  if (!ID.test(id) || id === "hosted" || !existsSync(`hosted/${id}/manifest.json`)) continue;
  const taken = independent(id, plugins, existsSync);
  if (taken) {
    console.error(`::warning::hosted/${id} skipped: ${taken}`);
    continue;
  }
  const { version } = JSON.parse(readFileSync(`hosted/${id}/manifest.json`, "utf8"));
  if (listed.get(id)?.hosted?.version === version) continue;
  console.log(id);
}
