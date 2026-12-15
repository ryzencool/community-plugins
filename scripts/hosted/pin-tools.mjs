#!/usr/bin/env node
// Writes tools.json's pins; atomd's release scripts run it on a checkout of
// this repo beside atomd's, so nobody fills a SHA-256 by hand:
//
//   node scripts/hosted/pin-tools.mjs atomd-build <atomd>/crates/atomd-plugin-host/src/plugins/build_tool.json
//       (scripts/release-build-tool.sh: the build tool atomd itself pins)
//   node scripts/hosted/pin-tools.mjs atomd --version <v> --url <archive> --sha256 <hex> [--exe <path in it>]
//       (desktop/scripts/publish-update.sh: the macOS app whose CLI runs `atomd plugin check`)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = join(dirname(fileURLToPath(import.meta.url)), "tools.json");
const tools = JSON.parse(readFileSync(file, "utf8"));
const [what, ...args] = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const SHA = /^[0-9a-f]{64}$/;

if (what === "atomd-build" && args[0]) {
  const pins = JSON.parse(readFileSync(args[0], "utf8"));
  const platforms = {};
  for (const [platform, p] of Object.entries(pins.platforms ?? {})) {
    if (p.sha256 && !SHA.test(p.sha256)) throw new Error(`${platform}: ${p.sha256} is not a SHA-256`);
    platforms[platform] = { file: p.file, sha256: p.sha256 ?? "", size: p.size ?? 0 };
  }
  tools["atomd-build"] = { version: pins.version, nsh: pins.nsh, urls: pins.urls, platforms };
  tools.nsh = { version: `v${pins.nsh}` };
} else if (what === "atomd" && opt("--version") && opt("--url") && SHA.test(opt("--sha256") ?? "")) {
  tools.atomd = {
    version: opt("--version"),
    url: opt("--url"),
    sha256: opt("--sha256"),
    exe: opt("--exe") ?? tools.atomd?.exe ?? "atomd.app/Contents/MacOS/atomd",
  };
} else {
  console.error("usage: pin-tools.mjs atomd-build <build_tool.json> | atomd --version <v> --url <url> --sha256 <hex> [--exe <path>]");
  process.exit(2);
}
writeFileSync(file, JSON.stringify(tools, null, 2) + "\n");
console.log(`scripts/hosted/tools.json: ${what} pinned`);
