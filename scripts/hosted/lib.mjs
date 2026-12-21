// Hosted plugins: atomd sends a plugin's source (not a build) as a pull
// request adding hosted/<id>/; this registry builds, reviews, signs and
// releases it. The rules below are atomd's own (atomd-plugin-host,
// plugins/publish.rs: pack, rules, review): keep them the same.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// The plugin API atomd serves: a plugin is written for it, or, a package
// of data alone (themes, icon packs …: it calls nothing), for an earlier one.
const API = 2;
const DATA = new Set(["themes", "skills", "iconPacks", "toolbarLayouts", "markFormats", "webClip"]);
export const apiServed = (m) => {
  if (m.api === undefined || m.api === API) return true;
  const kinds = Object.keys(m.contributes ?? {});
  return Number.isInteger(m.api) && m.api >= 1 && m.api < API && kinds.length > 0 && kinds.every((k) => DATA.has(k));
};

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
    if (!apiServed(m)) problems.push(`manifest.json api must be ${API} (an earlier one only for themes, icon packs and other data)`);
    if (typeof m.description === "string" && [...m.description].length > 250) problems.push("description longer than 250 characters");
  }
  if (n && m) {
    if (n.id !== `dev.atomd.plugin.${id}`) problems.push(`nsh.json id must be dev.atomd.plugin.${id}`);
    if (n.version !== m.version) problems.push(`nsh.json version ${n.version} ≠ manifest.json ${m.version}`);
  }
  if (m) problems.push(...skillRules(m, files));
  if (!LICENSES.some(file)) problems.push("a LICENSE file is required");
  if (!file("README.md")) problems.push("README.md is required");
  return { problems, manifest: m, nsh: n };
}

// Skills a plugin carries (manifest `contributes.skills`, API 1.65): a
// folder whose subfolders with a SKILL.md are skills (Agent Skills format,
// agentskills.io). atomd checks the same (atomd-core skill.rs `problems`,
// plugin-host publish.rs `skill_rules`). atomd's agent reads a skill's
// files; it never runs its scripts, but other agents might: scan() reads them.
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
const SKILLS_MAX = 32;
const SKILL_DEPTH_MAX = 4;

export const validSkillName = (n) =>
  n.length > 0 && n.length <= SKILL_NAME_MAX && /^[a-z0-9-]+$/.test(n) && !n.startsWith("-") && !n.endsWith("-") && !n.includes("--");

/** A SKILL.md's front matter's top-level string values (plain, quoted,
 * or a `|` / `>` block), and its body; null without front matter. */
export function skillParts(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0].trim() !== "---") return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return null;
  const front = {};
  for (let i = 1; i < end; i++) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    let value = m[2].trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < end && (/^\s/.test(lines[i + 1]) || lines[i + 1] === "")) block.push(lines[++i].trim());
      value = block.join(value.startsWith(">") ? " " : "\n").trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    front[m[1]] = value;
  }
  return { front, body: lines.slice(end + 1).join("\n") };
}

/** What is wrong with a SKILL.md in folder `folder` (none: []). */
export function skillProblems(text, folder) {
  const parts = skillParts(text);
  if (!parts) return ["it has no front matter: start with `---`, `name:` and `description:`, then `---`"];
  const out = [];
  const name = (parts.front.name ?? "").trim();
  if (!name) out.push("`name` is missing");
  else if (!validSkillName(name)) out.push(`\`name\` \`${name}\`: lowercase letters, digits and hyphens, at most ${SKILL_NAME_MAX}, no hyphen first, last or twice`);
  else if (name !== folder) out.push(`\`name\` \`${name}\` is not its folder's name \`${folder}\``);
  const description = (parts.front.description ?? "").trim();
  if (!description) out.push("`description` is missing: say what it does and when to use it");
  else if ([...description].length > SKILL_DESCRIPTION_MAX) out.push(`\`description\` is over ${SKILL_DESCRIPTION_MAX} characters`);
  if (!parts.body.trim()) out.push("it has no instructions after the front matter");
  return out;
}

/** The skills folder's problems: each skill's SKILL.md checked (a skill
 * folder inside another's is the outer one's file). */
export function skillRules(manifest, files) {
  const root = manifest?.contributes?.skills;
  if (typeof root !== "string") return [];
  const base = root.replace(/^\.\//, "").replace(/\/+$/, "");
  const folders = files
    .map((f) => f.path)
    .filter((p) => p.startsWith(`${base}/`) && p.endsWith("/SKILL.md"))
    .map((p) => p.slice(base.length + 1, -"/SKILL.md".length))
    .filter((f) => f && f.split("/").length <= SKILL_DEPTH_MAX && f.split("/").every((c) => !c.startsWith(".")))
    .sort();
  const skills = folders.filter((f) => !folders.some((o) => f.startsWith(`${o}/`)));
  if (!skills.length) return [`${base}/ has no skill: a folder in it with a SKILL.md is one`];
  if (skills.length > SKILLS_MAX) return [`skills: more than ${SKILLS_MAX}`];
  const problems = [];
  for (const f of skills) {
    const text = files.find((x) => x.path === `${base}/${f}/SKILL.md`).bytes.toString("utf8");
    for (const p of skillProblems(text, f.split("/").pop())) problems.push(`${base}/${f}/SKILL.md: ${p}`);
  }
  return problems;
}

const IMAGE = /\.(png|jpe?g|webp|gif|svg|ico)$/i;
const AUDIO = /\.(mp3|wav|m4a|ogg)$/i;
const FONT = /\.(woff2?|ttf|otf)$/i;
const TEXT = /\.(tsx?|jsx?|mjs|cjs|json|md|txt|css|svg|html|ya?ml|toml|csv|sh|bash|zsh|py|rb|pl|ps1|bat)$|(^|\/)(LICEN[CS]E|COPYING)[^/]*$/i;
// A script beside a skill: atomd's agent never runs it, but another agent
// reading the skill might, so a reviewer reads it.
const SKILL_SCRIPT = /\.(sh|bash|zsh|py|rb|pl|ps1|bat|js|mjs|cjs|ts)$/i;
const CODE = /\.(tsx?|jsx?|mjs|cjs)$/i;

/** What a reviewer should look at in the source (never a reason to
 * merge): dynamic code, minified or generated code, embedded blobs,
 * binaries that aren't images, audio or fonts, files atomd never sends. */
export function scan(files, manifest) {
  const notes = [];
  const skills = typeof manifest?.contributes?.skills === "string" ? manifest.contributes.skills.replace(/^\.\//, "").replace(/\/+$/, "") + "/" : null;
  for (const { path, bytes } of files) {
    if (/(^|\/)(node_modules|\.nsh|\.git)\//.test(path) || /\.(nshpkg|nshc|secret|cert|pem|key|p12|pfx|jks|keystore)$/.test(path)) {
      notes.push(`${path}: not source (atomd never sends it)`);
      continue;
    }
    if (!TEXT.test(path)) {
      if (!IMAGE.test(path) && !AUDIO.test(path) && !FONT.test(path)) notes.push(`${path}: a binary file`);
      continue;
    }
    if (skills && path.startsWith(skills) && SKILL_SCRIPT.test(path)) notes.push(`${path}: a skill's script (atomd never runs it; other agents might)`);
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
