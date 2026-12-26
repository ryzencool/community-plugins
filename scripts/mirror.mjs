#!/usr/bin/env node
// Copies the registry and every plugin's latest release to the mirror atomd
// reads first (Qiniu Kodo, over S3), laid out like a folder registry:
//
//   plugins.json
//   revocations.json
//   repos/<owner>/<name>/manifest.json                     the latest version
//   repos/<owner>/<name>/<icon>                            its logo, as plugins.json names it
//   repos/<owner>/<name>/README.md, CHANGELOG.md           its marketplace page (and README.<locale>.md, i18n/<locale>.json)
//   repos/<owner>/<name>/<image>                           the images its README shows, by relative path
//   repos/<owner>/<name>/releases/<version>/manifest.json
//   repos/<owner>/<name>/releases/<version>/plugin.nshpkg
//   hosted/<id>/README.md, CHANGELOG.md, nsh.json, <icon>, <image>   a plugin hosted here
//   hosted/<id>/releases/<version>/manifest.json, plugin.nshpkg       (this repo's release <id>@<version>)
//
// The mirror is only a transport: atomd verifies every package against its
// root and applies the signed revocations, wherever they came from.
//
//   node scripts/mirror.mjs        (DRY_RUN=1 to stop before uploading)
//
// Env: MIRROR_S3_ENDPOINT, MIRROR_S3_BUCKET, MIRROR_S3_ACCESS_KEY_ID,
// MIRROR_S3_SECRET_ACCESS_KEY, MIRROR_S3_REGION (cn-east-1), MIRROR_PREFIX
// (atomd/plugins), MIRROR_PUBLIC_URL (https://qns3.chatgo.pro/atomd/plugins).
// Needs the `aws` CLI. A release is uploaded before the manifest naming it,
// so the mirror never points at a release it doesn't have.
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = (k, d) => process.env[k] || d;
const dry = env("DRY_RUN") === "1";
const prefix = env("MIRROR_PREFIX", "atomd/plugins");
const pub = env("MIRROR_PUBLIC_URL", "https://qns3.chatgo.pro/atomd/plugins").replace(/\/$/, "");
const s3 = {
  endpoint: env("MIRROR_S3_ENDPOINT"),
  bucket: env("MIRROR_S3_BUCKET"),
  key: env("MIRROR_S3_ACCESS_KEY_ID"),
  secret: env("MIRROR_S3_SECRET_ACCESS_KEY"),
  region: env("MIRROR_S3_REGION", "cn-east-1"),
};
if (!dry && !s3.bucket && process.env.GITHUB_ACTIONS) {
  // A fork, or the secrets not set yet: nothing to mirror to.
  console.log("::notice::MIRROR_S3_* secrets are not set: skipping the mirror");
  process.exit(0);
}
if (!dry) for (const [k, v] of Object.entries(s3)) if (!v) throw new Error(`MIRROR_S3_${k.toUpperCase()} is not set`);

// Same rules as atomd (distribution.rs): these go into URLs and keys.
const REPO = /^[\w.-]+\/[\w.-]+$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;
const FILES = [["manifest.json", "application/json"], ["plugin.nshpkg", "application/octet-stream"]];
/** A plugin that draws in atomd's own engine ships this beside its package. */
const COMPONENTS = ["components.nshpkg", "application/octet-stream"];
/** The release files of a plugin whose manifest is `manifest`. */
const filesOf = (manifest) => (manifest?.components ? [...FILES, COMPONENTS] : FILES);
const IMMUTABLE = "public, max-age=31536000, immutable";
const FRESH = "no-cache, max-age=0";

const headers = { "User-Agent": "atomd-community-plugins" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
/** The bytes at `url`, or null when it isn't there (404). */
async function get(url, auth = false) {
  const r = await fetch(url, { headers: auth ? headers : { "User-Agent": headers["User-Agent"] } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const md5 = (bytes) => createHash("md5").update(bytes).digest("hex");
const aws = (args, stdio) => execFileSync("aws", ["--endpoint-url", s3.endpoint, ...args], {
  stdio,
  maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, AWS_ACCESS_KEY_ID: s3.key, AWS_SECRET_ACCESS_KEY: s3.secret, AWS_DEFAULT_REGION: s3.region },
});
/**
 * What the bucket holds: path to MD5 (the ETag of a file uploaded in one
 * part, as all that change in place are). Asked of the bucket, not the CDN:
 * the CDN slims images on their way out, so none ever equals its source.
 * Null in a dry run without the bucket's keys.
 */
const held = Object.values(s3).every(Boolean)
  ? new Map((JSON.parse(aws(["s3api", "list-objects-v2", "--bucket", s3.bucket, "--prefix", `${prefix}/`,
      "--query", "Contents[].[Key,ETag]", "--output", "json"], ["ignore", "pipe", "inherit"]).toString()) ?? [])
      .map(([key, etag]) => [key.slice(prefix.length + 1), etag.replaceAll('"', "")]))
  : null;
/** Whether the mirror has these bytes at `path`. */
async function holds(path, bytes) {
  if (held) return held.get(path) === md5(bytes);
  const now = await get(`${pub}/${path}?t=${Date.now()}`).catch(() => null);
  return !!now?.equals(bytes);
}

const work = mkdtempSync(join(tmpdir(), "mirror-"));
const refresh = [];
let uploads = 0;
function put(path, bytes, type, cache) {
  uploads++;
  // Two READMEs (its languages) show the same images: once is enough.
  held?.set(path, md5(bytes));
  console.log(`${dry ? "would upload" : "upload"} ${path} (${bytes.length} bytes)`);
  if (dry) return;
  const file = join(work, String(uploads));
  writeFileSync(file, bytes);
  aws(["s3", "cp", file, `s3://${s3.bucket}/${prefix}/${path}`,
    "--no-progress", "--content-type", type, "--cache-control", cache], ["ignore", "ignore", "inherit"]);
  if (cache === FRESH) refresh.push(`${pub}/${path}`);
}
/** Uploads a file that changes in place, when it differs from the mirror's. */
async function putFresh(path, bytes, type = "application/json") {
  if (!(await holds(path, bytes))) put(path, bytes, type, FRESH);
}

const ICON_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml" };
const IMAGE_TYPES = { ...ICON_TYPES, gif: "image/gif" };
/** The most README images mirrored per plugin, and their largest size. */
const IMAGES_MAX = 24;
const IMAGE_BYTES_MAX = 5 * 1024 * 1024;
/** A plugin's own translations, which atomd shows in its language before it is installed. */
const READMES = ["README.md", "README.zh-CN.md", "README.zh-TW.md", "README.en.md"];
const CATALOGS = ["i18n/zh-CN.json", "i18n/zh-TW.json"];
const docType = (doc) => (doc.endsWith(".md") ? "text/markdown; charset=utf-8" : "application/json");

/** `dest` as a path in the repo (as atomd's docs.rs reads it), or null. */
function repoPath(dest) {
  dest = dest.trim();
  if (!dest || dest.startsWith("#") || dest.startsWith("//") || dest.includes("://")) return null;
  const colon = dest.indexOf(":");
  if (colon >= 0 && !dest.slice(0, colon).includes("/")) return null;
  const parts = [];
  for (const seg of dest.split(/[#?]/)[0].replace(/^\/+/, "").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

/** The relative images a README shows: Markdown's `![](…)` and `<img src>`. */
function readmeImages(md) {
  const found = new Set();
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)) found.add(m[1]);
  for (const m of md.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) found.add(m[1]);
  return [...found].map(repoPath).filter((p) => p && IMAGE_TYPES[p.split(".").pop().toLowerCase()]);
}

const failed = [];
const plugins = JSON.parse(readFileSync("plugins.json", "utf8"));
const REGISTRY = env("GITHUB_REPOSITORY", "ryzencool/community-plugins");
for (const { id, icon, hosted } of plugins.filter((p) => p.hosted)) {
  // Hosted here (scripts/hosted/): its release is this repo's `<id>@<version>`,
  // its page and logo come from hosted/<id>/ in this checkout.
  try {
    const { version } = hosted;
    if (!VERSION.test(version ?? "") || version.includes("..") || !/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(id)) throw new Error("not a hosted entry");
    const dir = `hosted/${id}/releases/${version}`;
    let manifest = null;
    try { manifest = JSON.parse(readFileSync(`hosted/${id}/manifest.json`, "utf8")); } catch { /* checked elsewhere */ }
    for (const [file, type] of filesOf(manifest)) {
      const head = await fetch(`${pub}/${dir}/${file}`, { method: "HEAD" }).catch(() => null);
      if (head?.ok) continue;
      const bytes = await get(`https://github.com/${REGISTRY}/releases/download/${id}@${version}/${file}`, true);
      if (!bytes) throw new Error(`release ${id}@${version} has no ${file}`);
      put(`${dir}/${file}`, bytes, type, IMMUTABLE);
    }
    const local = (path) => { try { return readFileSync(`hosted/${id}/${path}`); } catch { return null; } };
    const type = icon && ICON_TYPES[icon.split(".").pop().toLowerCase()];
    if (type && !icon.split("/").some((c) => c === ".." || !c)) {
      const bytes = local(icon);
      if (bytes) await putFresh(`hosted/${id}/${icon}`, bytes, type);
    }
    for (const doc of [...READMES, ...CATALOGS, "CHANGELOG.md", "nsh.json"]) {
      const bytes = local(doc);
      if (!bytes) continue;
      await putFresh(`hosted/${id}/${doc}`, bytes, docType(doc));
      if (!READMES.includes(doc)) continue;
      for (const path of readmeImages(bytes.toString("utf8")).slice(0, IMAGES_MAX)) {
        const image = local(path);
        if (image && image.length <= IMAGE_BYTES_MAX) await putFresh(`hosted/${id}/${path}`, image, IMAGE_TYPES[path.split(".").pop().toLowerCase()]);
      }
    }
  } catch (e) {
    failed.push(`${id}: ${e.message}`);
  }
}
for (const { id, repo, icon } of plugins.filter((p) => !p.hosted)) {
  try {
    if (!REPO.test(repo)) throw new Error(`repo \`${repo}\` is not owner/name`);
    const latest = await get(`https://raw.githubusercontent.com/${repo}/HEAD/manifest.json`);
    if (!latest) throw new Error("no manifest.json on its default branch");
    const manifest = JSON.parse(latest);
    const { version } = manifest;
    if (!VERSION.test(version ?? "") || version.includes("..")) throw new Error(`\`${version}\` is not a version`);
    const dir = `repos/${repo}/releases/${version}`;
    let missing = false;
    for (const [file, type] of filesOf(manifest)) {
      // Releases never change: one already mirrored stays.
      const head = await fetch(`${pub}/${dir}/${file}`, { method: "HEAD" }).catch(() => null);
      if (head?.ok) continue;
      const bytes = await get(`https://github.com/${repo}/releases/download/${version}/${file}`, true);
      if (!bytes) {
        missing = true;
        break;
      }
      put(`${dir}/${file}`, bytes, type, IMMUTABLE);
    }
    // Not released yet: the mirror keeps naming the previous version.
    if (missing) console.log(`${id}: release ${version} isn't published yet`);
    else await putFresh(`repos/${repo}/manifest.json`, latest);
    // Its logo, shown before it is installed (validated with the entry).
    const type = icon && ICON_TYPES[icon.split(".").pop().toLowerCase()];
    if (type && !icon.split("/").some((c) => c === ".." || !c)) {
      const bytes = await get(`https://raw.githubusercontent.com/${repo}/HEAD/${icon}`);
      if (bytes) await putFresh(`repos/${repo}/${icon}`, bytes, type);
    }
    // Its marketplace page: README and changelog, and the README's images.
    for (const doc of [...READMES, ...CATALOGS, "CHANGELOG.md"]) {
      const bytes = await get(`https://raw.githubusercontent.com/${repo}/HEAD/${doc}`);
      if (!bytes) continue;
      await putFresh(`repos/${repo}/${doc}`, bytes, docType(doc));
      if (!READMES.includes(doc)) continue;
      for (const path of readmeImages(bytes.toString("utf8")).slice(0, IMAGES_MAX)) {
        const image = await get(`https://raw.githubusercontent.com/${repo}/HEAD/${path}`);
        if (image && image.length <= IMAGE_BYTES_MAX) {
          await putFresh(`repos/${repo}/${path}`, image, IMAGE_TYPES[path.split(".").pop().toLowerCase()]);
        }
      }
    }
  } catch (e) {
    failed.push(`${id}: ${e.message}`);
  }
}
// The list last: an entry appears once its release is there.
await putFresh("revocations.json", readFileSync("revocations.json"));
await putFresh("plugins.json", readFileSync("plugins.json"));

// Qiniu's CDN keeps what it served past `no-cache`: refresh what changed.
if (!dry && refresh.length) {
  const path = "/v2/tune/refresh";
  const sign = createHmac("sha1", s3.secret).update(`${path}\n`).digest("base64").replace(/\+/g, "-").replace(/\//g, "_"); // padded, as Qiniu wants
  const r = await fetch(`https://fusion.qiniuapi.com${path}`, {
    method: "POST",
    headers: { Authorization: `QBox ${s3.key}:${sign}`, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: refresh }),
  });
  console.log(`CDN refresh: ${r.status} ${await r.text()}`);
}
console.log(`${uploads} file(s) ${dry ? "to upload" : "uploaded"}`);
if (failed.length) {
  console.error(failed.join("\n"));
  process.exit(1);
}
