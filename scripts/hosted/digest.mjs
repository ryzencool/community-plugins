#!/usr/bin/env node
// The source digest of a folder, as atomd computes it before sending
// (`sha256sum` of each file, sorted by path, hashed):
//   node scripts/hosted/digest.mjs hosted/<id>
import { digest, readTree } from "./lib.mjs";

console.log(digest(readTree(process.argv[2] ?? ".")));
