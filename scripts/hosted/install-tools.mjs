#!/usr/bin/env node
// Installs the tools the hosted-plugin workflows run, pinned in tools.json
// and checked by SHA-256: atomd-build (build, type check, test) and atomd's
// CLI (`atomd plugin check`, from its macOS release). A tool whose env var is already set (a local
// path: ATOMD_BUILD, ATOMD_CLI) is kept. Prints `NAME=path` lines, and
// appends them to $GITHUB_ENV in Actions.
//
//   node scripts/hosted/install-tools.mjs [atomd-build] [atomd]
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const tools = JSON.parse(readFileSync(join(here, "tools.json"), "utf8"));
const want = process.argv.slice(2).length ? process.argv.slice(2) : ["atomd-build", "atomd"];
const root = join(process.env.RUNNER_TEMP || tmpdir(), "atomd-tools");
const os = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch];
const platform = `${os}-${arch}`;
const lines = [];

async function download(urls, sha, size, file) {
  if (!sha) throw new Error(`${file}: no SHA-256 pinned in scripts/hosted/tools.json`);
  const errors = [];
  for (const url of urls) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      if (size && bytes.length !== size) throw new Error(`${bytes.length} bytes, not ${size}`);
      if (sha256(bytes) !== sha) throw new Error("SHA-256 differs");
      return bytes;
    } catch (e) {
      errors.push(`${url}: ${e.message}`);
    }
  }
  throw new Error(errors.join("\n"));
}

function unzip(bytes, dir, name) {
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, name);
  writeFileSync(zip, bytes);
  execFileSync("unzip", ["-q", "-o", zip, "-d", dir]);
}

if (want.includes("atomd-build")) {
  if (process.env.ATOMD_BUILD) lines.push(`ATOMD_BUILD=${process.env.ATOMD_BUILD}`);
  else {
    const t = tools["atomd-build"];
    const p = t.platforms[platform];
    if (!p) throw new Error(`atomd-build ${t.version} has no ${platform} build`);
    const dir = join(root, `atomd-build-${t.version}`);
    const exe = join(dir, os === "windows" ? "atomd-build.exe" : "atomd-build");
    if (!existsSync(exe)) {
      const urls = t.urls.map((u) => u.replace("{version}", t.version).replace("{file}", p.file));
      unzip(await download(urls, p.sha256, p.size, p.file), dir, p.file);
      chmodSync(exe, 0o755);
      if (os === "macos") {
        try { execFileSync("xattr", ["-dr", "com.apple.quarantine", dir]); } catch {}
      }
    }
    lines.push(`ATOMD_BUILD=${exe}`);
  }
}

if (want.includes("atomd")) {
  if (process.env.ATOMD_CLI) lines.push(`ATOMD_CLI=${process.env.ATOMD_CLI}`);
  else {
    const t = tools.atomd;
    if (!t.url) throw new Error("scripts/hosted/tools.json: atomd is not pinned yet (atomd's desktop/scripts/publish-update.sh pins the release it publishes)");
    const dir = join(root, `atomd-${t.version}`);
    const exe = join(dir, t.exe);
    if (!existsSync(exe)) {
      // The macOS release archive (.tar.gz holding atomd.app), or a zip.
      const name = t.url.split("/").pop();
      const bytes = await download([t.url], t.sha256, 0, name);
      if (name.endsWith(".zip")) unzip(bytes, dir, name);
      else {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, name), bytes);
        execFileSync("tar", ["-xzf", join(dir, name), "-C", dir]);
      }
    }
    lines.push(`ATOMD_CLI=${exe}`);
  }
}

console.log(lines.join("\n"));
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, lines.join("\n") + "\n");
