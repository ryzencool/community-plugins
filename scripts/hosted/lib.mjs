// Hosted plugins: atomd sends a plugin's source (not a build) as a pull
// request adding hosted/<id>/; this registry builds, reviews, signs and
// releases it. The rules below are atomd's own (atomd-plugin-host,
// plugins/publish.rs: pack, rules, review): keep them the same.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const ID = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;
export const RISKY_KINDS = ["network", "fs", "process"];
export const RISKY_HOST = ["atomd.plugins.call", "atomd.plugins.listen", "atomd.commands.run", "atomd.vault.delete"];
export const LABELS = {
  checksFailed: "checks-failed",
  needsReview: "needs-review",
  autoApproved: "auto-approved",
  approved: "approved",
  changesRequested: "changes-requested",
  rejected: "rejected",
};
const LICENSES = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING"];

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The files of `dir` as [{path, bytes}], by path in byte order. */
export function readTree(dir) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      const st = statSync(join(dir, path), { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) out.push({ path, bytes: readFileSync(join(dir, path)) });
    }
  };
  walk("");
  return out.sort((a, b) => (Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))));
}

/** The source digest atomd shows and puts in the pull request: SHA-256 of
 * `sha256sum`'s listing of the files, sorted by path. */
export function digest(files) {
  const listing = files.map((f) => `${sha256(f.bytes)}  ${f.path}\n`).join("");
  return sha256(Buffer.from(listing));
}

/** Each grant of nsh.json's capabilities, one string each. */
export function grants(capabilities) {
  const out = [];
  const walk = (prefix, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const k of Object.keys(v).sort()) walk(prefix ? `${prefix}.${k}` : k, v[k]);
    } else if (Array.isArray(v)) {
      for (const item of v) out.push(`${prefix}:${typeof item === "string" ? item : JSON.stringify(item)}`);
    } else if (v !== null && v !== false && v !== undefined) {
      out.push(`${prefix}=${JSON.stringify(v)}`);
    }
  };
  walk("", capabilities ?? {});
  return [...new Set(out)].sort();
}

/** Whether a maintainer must read it: a first version, new permissions,
 * or network, files, processes, other plugins, atomd's commands. */
export function review(capabilities, previous) {
  const now = grants(capabilities);
  const reasons = [];
  let newGrants = [];
  if (previous === undefined || previous === null) reasons.push("first version");
  else {
    const before = new Set(grants(previous));
    newGrants = now.filter((g) => !before.has(g));
  }
  if (newGrants.length) reasons.push(`new permissions: ${newGrants.join(", ")}`);
  const risky = now.filter((g) =>
    RISKY_KINDS.some((k) => g.startsWith(`${k}.`) || g.startsWith(`${k}:`) || g.startsWith(`${k}=`)) ||
    (g.startsWith("host:") && RISKY_HOST.some((r) => g.slice(5).startsWith(r))));
  if (risky.length) reasons.push(`asks for ${risky.join(", ")}`);
  return { automatic: reasons.length === 0, reasons, newGrants };
}

/** Why hosted plugin `id` would take over a plugin released from its own
 * repo, or null. One id is either hosted here or released from its own
 * repo, never both: the registry's key (certified for every plugin) never
 * signs a plugin with a key of its own, and atomd refuses that too
 * (atomd-plugin-host distribution.rs `check_signer`). `plugins`:
 * plugins.json; `has(path)`: whether the registry has that file. */
export function independent(id, plugins, has) {
  const listed = plugins.find((p) => p.id === id && p.repo);
  if (listed) return `${id} is released from its own repo (${listed.repo}): it cannot be hosted here`;
  for (const path of [`keys/${id}.pub`, `certs/${id}.cert`]) {
    if (has(path)) return `${id} has a release key of its own (${path}): it cannot be hosted here`;
  }
  return null;
}

/** What keeps hosted/<id>/ out of the registry (atomd checks the same
 * before sending). `files`: [{path, bytes}] of the folder. */
export function rules(id, files) {
  const problems = [];
  const file = (p) => files.find((f) => f.path === p);
  const json = (p) => {
    const f = file(p);
    if (!f) { problems.push(`${p} is missing`); return null; }
    try { return JSON.parse(f.bytes.toString("utf8")); } catch (e) { problems.push(`${p}: ${e.message}`); return null; }
  };
  const m = json("manifest.json");
  const n = json("nsh.json");
  if (!ID.test(id)) problems.push(`\`${id}\` is not a plugin id`);
  if (/atomd|plugin/i.test(id)) problems.push(`the id \`${id}\` must not contain "atomd" or "plugin"`);
  if (id === "hosted") problems.push("the id `hosted` is the registry's own (keys/hosted.pub, certs/hosted.cert)");
  if (m) {
    if (m.id !== id) problems.push(`manifest.json id is ${m.id}, the folder is hosted/${id}`);
    if (!VERSION.test(m.version ?? "") || m.version.includes("..")) problems.push(`\`${m.version}\` is not a version`);
    if (m.api !== undefined && m.api !== 1) problems.push("manifest.json api must be 1");
    if (typeof m.description === "string" && [...m.description].length > 250) problems.push("description longer than 250 characters");
  }
  if (n && m) {
    if (n.id !== `dev.atomd.plugin.${id}`) problems.push(`nsh.json id must be dev.atomd.plugin.${id}`);
    if (n.version !== m.version) problems.push(`nsh.json version ${n.version} ≠ manifest.json ${m.version}`);
  }
  if (!LICENSES.some(file)) problems.push("a LICENSE file is required");
  if (!file("README.md")) problems.push("README.md is required");
  return { problems, manifest: m, nsh: n };
}

const IMAGE = /\.(png|jpe?g|webp|gif|svg|ico)$/i;
const AUDIO = /\.(mp3|wav|m4a|ogg)$/i;
const FONT = /\.(woff2?|ttf|otf)$/i;
const TEXT = /\.(tsx?|jsx?|mjs|cjs|json|md|txt|css|svg|html|ya?ml|toml|csv)$|(^|\/)(LICEN[CS]E|COPYING)[^/]*$/i;
const CODE = /\.(tsx?|jsx?|mjs|cjs)$/i;

/** What a reviewer should look at in the source (never a reason to
 * merge): dynamic code, minified or generated code, embedded blobs,
 * binaries that aren't images, audio or fonts, files atomd never sends. */
export function scan(files) {
  const notes = [];
  for (const { path, bytes } of files) {
    if (/(^|\/)(node_modules|\.nsh|\.git)\//.test(path) || /\.(nshpkg|nshc|secret|cert|pem|key|p12|pfx|jks|keystore)$/.test(path)) {
      notes.push(`${path}: not source (atomd never sends it)`);
      continue;
    }
    if (!TEXT.test(path)) {
      if (!IMAGE.test(path) && !AUDIO.test(path) && !FONT.test(path)) notes.push(`${path}: a binary file`);
      continue;
    }
    if (!CODE.test(path) || path.startsWith("atomd/")) continue;
    const text = bytes.toString("utf8");
    if (/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*["'`]/.test(text)) notes.push(`${path}: runs code built from strings (eval / Function)`);
    if (text.split("\n").some((l) => l.length > 2000)) notes.push(`${path}: a line over 2000 characters (minified or generated?)`);
    if (/["'`][A-Za-z0-9+/=]{4096,}["'`]/.test(text)) notes.push(`${path}: a long base64 string (an embedded blob?)`);
    if (/\b(atob|fromCharCode)\s*\(/.test(text) && /\\x[0-9a-f]{2}.*\\x[0-9a-f]{2}.*\\x[0-9a-f]{2}/i.test(text)) notes.push(`${path}: escaped strings decoded at run time (obfuscated?)`);
  }
  return notes;
}

/** The English name the registry lists (a `%key%` from i18n/en.json, or
 * inline translations). */
export function englishName(manifest, files) {
  const name = manifest?.name;
  if (name && typeof name === "object") return name.en ?? Object.values(name)[0];
  const key = typeof name === "string" && /^%([^%]+)%$/.exec(name)?.[1];
  if (!key) return name;
  const en = files.find((f) => f.path === "i18n/en.json");
  try {
    const strings = JSON.parse(en.bytes.toString("utf8"));
    return typeof strings[key] === "string" ? strings[key] : name;
  } catch {
    return name;
  }
}

/** Same for the description. */
export const englishText = (value, files) => englishName({ name: value }, files);
