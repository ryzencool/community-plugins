#!/usr/bin/env node
// Validates plugins.json and, for the entries a pull request adds or changes,
// the plugin's repository and release. Run from the registry root:
//
//   node scripts/validate.mjs [--base <git ref>] [--require-release]
//
// Needs `nsh` on PATH for the package check, and GITHUB_TOKEN for the API.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const args = process.argv.slice(2);
const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : null;
const requireRelease = args.includes("--require-release");
// The plugin API atomd serves: a plugin is written for it, or, a package
// of data alone (themes, icon packs …: it calls nothing), for an earlier one.
const API = 2;
const DATA = new Set(["themes", "skills", "iconPacks", "toolbarLayouts", "markFormats", "webClip"]);
const apiServed = (m) => {
  if (m.api === undefined || m.api === API) return true;
  const kinds = Object.keys(m.contributes ?? {});
  return Number.isInteger(m.api) && m.api >= 1 && m.api < API && kinds.length > 0 && kinds.every((k) => DATA.has(k));
};

const ID = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
// An entry names its repo, or, for a plugin hosted here (its source in
// hosted/<id>/, built, signed and released by this repo: scripts/hosted/),
// `hosted: {version, owner}`, which only that workflow writes.
const FIELDS = ["id", "name", "author", "description"];
const OPTIONAL = ["platforms", "icon", "repo", "hosted"];
// A logo atomd shows (atomd-plugin-host discover.rs `read_icon`).
const ICON_MAX = 256 * 1024;
const ICON_TYPES = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46], svg: null };
// The names atomd accepts in a manifest's `platforms` (atomd-plugin-host platform.rs).
const PLATFORMS = ["macos", "windows", "linux", "ios", "android", "desktop", "mobile"];
const errors = [];
const summary = [];
const fail = (msg) => errors.push(msg);

const plugins = JSON.parse(readFileSync("plugins.json", "utf8"));
if (!Array.isArray(plugins)) throw new Error("plugins.json must be an array");

const seen = new Set();
for (const [i, p] of plugins.entries()) {
  const where = `plugins.json[${i}] (${p.id ?? "?"})`;
  for (const f of FIELDS) if (typeof p[f] !== "string" || !p[f].trim()) fail(`${where}: \`${f}\` is required`);
  for (const k of Object.keys(p)) if (!FIELDS.includes(k) && !OPTIONAL.includes(k)) fail(`${where}: unknown field \`${k}\``);
  if (p.platforms !== undefined) {
    if (!Array.isArray(p.platforms) || !p.platforms.length) fail(`${where}: \`platforms\` must be a non-empty array (leave it out to run everywhere)`);
    else for (const n of p.platforms) if (!PLATFORMS.includes(n)) fail(`${where}: \`platforms\` names \`${n}\` (${PLATFORMS.join(", ")})`);
  }
  if (!ID.test(p.id ?? "")) fail(`${where}: id must match ${ID}`);
  if (/atomd|plugin/i.test(p.id ?? "") && p.author !== "atomd") fail(`${where}: id must not contain "atomd" or "plugin"`);
  if (seen.has(p.id)) fail(`${where}: duplicate id`);
  seen.add(p.id);
  // One id is either hosted here (signed with the registry's key, certified
  // for every plugin) or released from its own repo (its own key), never
  // both: neither key may take over the other's plugin (scripts/hosted/lib.mjs
  // `independent`; atomd refuses it too).
  if (p.id === "hosted") fail(`${where}: \`hosted\` is the registry's own (keys/hosted.pub, certs/hosted.cert)`);
  if (p.hosted !== undefined) {
    if (p.repo !== undefined) fail(`${where}: a hosted plugin names no repo`);
    for (const path of [`keys/${p.id}.pub`, `certs/${p.id}.cert`]) {
      if (existsSync(path)) fail(`${where}: a hosted plugin has no key of its own (${path})`);
    }
    if (!/^[0-9][0-9A-Za-z.+-]{0,63}$/.test(p.hosted?.version ?? "")) fail(`${where}: hosted.version must be a version`);
    if (typeof p.hosted?.owner !== "string" || !p.hosted.owner) fail(`${where}: hosted.owner is required`);
    if (!existsSync(`hosted/${p.id}/manifest.json`)) fail(`${where}: no hosted/${p.id}/manifest.json`);
  } else {
    if (!/^[\w.-]+\/[\w.-]+$/.test(p.repo ?? "")) fail(`${where}: repo must be owner/name`);
    if (existsSync(`hosted/${p.id}`)) fail(`${where}: ${p.id} is hosted here (hosted/${p.id}/): choose another id`);
  }
  if ((p.description ?? "").length > 250) fail(`${where}: description longer than 250 characters`);
}

for (const dir of ["keys", "certs"]) {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const id = name.replace(/\.(pub|cert)$/, "");
    if (id !== "hosted" && existsSync(`hosted/${id}`)) fail(`${dir}/${name}: ${id} is hosted here (hosted/${id}/), signed with the registry's key`);
  }
}
if (existsSync("keys/hosted.pub") !== existsSync("certs/hosted.cert")) fail("keys/hosted.pub and certs/hosted.cert go together (scripts/hosted/setup.sh)");

let changed = plugins;
if (base) {
  let before = [];
  try {
    before = JSON.parse(execFileSync("git", ["show", `${base}:plugins.json`], { encoding: "utf8" }));
  } catch {}
  const old = new Map(before.map((p) => [p.id, JSON.stringify(p)]));
  changed = plugins.filter((p) => old.get(p.id) !== JSON.stringify(p));
}

const headers = { "User-Agent": "atomd-community-plugins" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
const get = async (url, as = "json") => {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return as === "json" ? r.json() : as === "text" ? r.text() : Buffer.from(await r.arrayBuffer());
};
const raw = (repo, path) => get(`https://raw.githubusercontent.com/${repo}/HEAD/${path}`);

// A manifest name may be localized (API 1.31): a plain string, inline
// translations, or a `%key%` from i18n/en.json. The registry lists it in
// English, the language atomd falls back to.
async function englishName(repo, name) {
  if (name && typeof name === "object") return name.en ?? Object.values(name)[0];
  const key = typeof name === "string" && /^%([^%]+)%$/.exec(name)?.[1];
  if (!key) return name;
  try {
    const en = await raw(repo, "i18n/en.json");
    return typeof en[key] === "string" ? en[key] : name;
  } catch {
    return name;
  }
}

// Hosted plugins are checked by the Hosted check and review workflows.
for (const p of changed.filter((p) => p.hosted === undefined)) {
  const where = p.id;
  try {
    const repo = await get(`https://api.github.com/repos/${p.repo}`);
    if (repo.private) fail(`${where}: ${p.repo} must be public`);
    if (!repo.license) fail(`${where}: ${p.repo} needs a license`);

    const m = await raw(p.repo, "manifest.json");
    const n = await raw(p.repo, "nsh.json");
    if (m.id !== p.id) fail(`${where}: manifest.json id is ${m.id}`);
    const name = await englishName(p.repo, m.name);
    if (name !== p.name) fail(`${where}: manifest.json name is ${JSON.stringify(name)}`);
    if (p.platforms !== undefined && !isDeepStrictEqual(p.platforms, m.platforms)) {
      fail(`${where}: \`platforms\` must equal manifest.json's (${JSON.stringify(m.platforms ?? null)})`);
    }
    if (m.author !== p.author) fail(`${where}: manifest.json author is ${m.author}`);
    if ((p.icon ?? null) !== (m.icon ?? null)) fail(`${where}: \`icon\` must equal manifest.json's (${JSON.stringify(m.icon ?? null)})`);
    if (p.icon !== undefined) {
      const path = String(p.icon);
      const ext = path.split(".").pop().toLowerCase();
      if (path.startsWith("/") || path.split("/").some((c) => c === ".." || !c)) fail(`${where}: \`icon\` must be a path in the repo`);
      else if (!(ext in ICON_TYPES)) fail(`${where}: \`icon\` must be a PNG, JPEG, WebP or SVG`);
      else {
        const r = await fetch(`https://raw.githubusercontent.com/${p.repo}/HEAD/${path}`);
        const bytes = r.ok ? Buffer.from(await r.arrayBuffer()) : null;
        const magic = ICON_TYPES[ext];
        if (!bytes) fail(`${where}: no ${path} on the default branch`);
        else if (bytes.length > ICON_MAX) fail(`${where}: ${path} is over 256 KB`);
        else if (magic && !magic.every((b, i) => bytes[i] === b)) fail(`${where}: ${path} is not a .${ext} image`);
        else if (!magic && /<script|<foreignobject|javascript:|<image|<use|@import|url\(/i.test(bytes.toString("utf8"))) {
          fail(`${where}: ${path} must load and run nothing (no scripts, <image>, <use>, url())`);
        }
      }
    }
    if (!apiServed(m)) fail(`${where}: manifest.json api must be ${API} (an earlier one only for themes, icon packs and other data)`);
    if (n.id !== `dev.atomd.plugin.${p.id}`) fail(`${where}: nsh.json id must be dev.atomd.plugin.${p.id}`);
    if (n.version !== m.version) fail(`${where}: nsh.json version ${n.version} ≠ manifest.json ${m.version}`);
    if (!existsSync(`keys/${p.id}.pub`)) fail(`${where}: add your release key's public key as keys/${p.id}.pub`);

    summary.push(`### ${p.name} (\`${p.id}\`) ${m.version}`, "", "Declared capabilities:", "", "```json",
      JSON.stringify(n.capabilities ?? {}, null, 2), "```", "");

    if (!existsSync(`certs/${p.id}.cert`)) {
      const msg = `${where}: not certified yet (a maintainer adds certs/${p.id}.cert after review)`;
      requireRelease ? fail(msg) : summary.push(`> ${msg}`, "");
      continue;
    }
    let pkg;
    try {
      pkg = await get(`https://github.com/${p.repo}/releases/download/${m.version}/plugin.nshpkg`, "bytes");
      const rm = await get(`https://github.com/${p.repo}/releases/download/${m.version}/manifest.json`);
      if (rm.id !== p.id || rm.version !== m.version) fail(`${where}: the release's manifest.json does not match`);
    } catch (e) {
      const msg = `${where}: no release ${m.version} with manifest.json and plugin.nshpkg (${e.message})`;
      requireRelease ? fail(msg) : summary.push(`> ${msg}`, "");
      continue;
    }
    const dir = mkdtempSync(join(tmpdir(), "atomd-"));
    writeFileSync(join(dir, "plugin.nshpkg"), pkg);
    try {
      const out = execFileSync("nsh", ["verify", join(dir, "plugin.nshpkg"), "--root", "root.pub",
        "--revocations", "revocations.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      if (!out.includes(`dev.atomd.plugin.${p.id} ${m.version} `)) fail(`${where}: package is not dev.atomd.plugin.${p.id} ${m.version}: ${out.trim()}`);
      summary.push(`Package: ${out.trim()}`, "");
    } catch (e) {
      fail(`${where}: package does not verify: ${(e.stderr || e.message).toString().trim()}`);
    }
  } catch (e) {
    fail(`${where}: ${e.message}`);
  }
}

if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
console.log(summary.join("\n"));
if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join("\n"));
  process.exit(1);
}
console.log(`✓ ${plugins.length} plugins, ${changed.length} checked`);
