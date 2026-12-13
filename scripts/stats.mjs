#!/usr/bin/env node
// Counts the community plugins' downloads, for the marketplace in atomd
// (its numbers, rankings and sorting), into `stats.json` on the mirror:
//
//   { "updated": "2026-12-13",
//     "plugins": { "<id>": { "downloads": 12840, "last30": 1320, "released": "2026-12-01T…Z" } } }
//
// A download is a `plugin.nshpkg` fetched (an install or an update) from
// either place it is served:
//   - GitHub Releases: each release asset's `download_count` (a running
//     total, kept daily to know the last 30 days);
//   - the mirror (Qiniu CDN): its access logs, one day at a time, kept for
//     30 days by Qiniu, so each day is counted once and kept here.
//
// What was counted is kept on the mirror too, `stats/history.json`:
//   { "<day>": { "github": { "<id>": total }, "mirror": { "<id>": n } } }
//
//   node scripts/stats.mjs        (DRY_RUN=1 to print instead of uploading)
//
// Env: as scripts/mirror.mjs (MIRROR_S3_*, MIRROR_PREFIX, MIRROR_PUBLIC_URL),
// GITHUB_TOKEN. Days are China's (UTC+8), as Qiniu's logs are.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const env = (k, d) => process.env[k] || d;
const dry = env("DRY_RUN") === "1";
const prefix = env("MIRROR_PREFIX", "atomd/plugins");
const pub = env("MIRROR_PUBLIC_URL", "https://qns3.chatgo.pro/atomd/plugins").replace(/\/$/, "");
const domain = new URL(pub).host;
const base = new URL(pub).pathname.replace(/\/$/, "");
const s3 = {
  endpoint: env("MIRROR_S3_ENDPOINT"),
  bucket: env("MIRROR_S3_BUCKET"),
  key: env("MIRROR_S3_ACCESS_KEY_ID"),
  secret: env("MIRROR_S3_SECRET_ACCESS_KEY"),
  region: env("MIRROR_S3_REGION", "cn-east-1"),
};
if (!dry && !s3.bucket && process.env.GITHUB_ACTIONS) {
  console.log("::notice::MIRROR_S3_* secrets are not set: skipping the stats");
  process.exit(0);
}
if (!dry) for (const [k, v] of Object.entries(s3)) if (!v) throw new Error(`MIRROR_S3_${k.toUpperCase()} is not set`);

const REPO = /^[\w.-]+\/[\w.-]+$/;
const DAY = 24 * 3600 * 1000;
/** `t`'s day in China, `YYYY-MM-DD`. */
const dayOf = (t) => new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
const today = dayOf(Date.now());
const daysBefore = (n) => dayOf(Date.now() - n * DAY);

const gh = { "User-Agent": "atomd-community-plugins", Accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) gh.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

/** Qiniu's API auth (QBox): the path (and query), signed. */
function qbox(path) {
  const sign = createHmac("sha1", s3.secret).update(`${path}\n`).digest("base64").replace(/\+/g, "-").replace(/\//g, "_");
  return `QBox ${s3.key}:${sign}`;
}

const plugins = JSON.parse(readFileSync("plugins.json", "utf8")).filter((p) => REPO.test(p.repo ?? ""));
const byRepo = new Map(plugins.map((p) => [p.repo.toLowerCase(), p.id]));

// What was counted before.
let history = {};
try {
  const r = await fetch(`${pub}/stats/history.json?t=${Date.now()}`);
  if (r.ok) history = await r.json();
  else if (r.status !== 404) throw new Error(`HTTP ${r.status}`);
} catch (e) {
  // Starting over would count the mirror's last 30 days again, not lose them.
  console.log(`::warning::stats/history.json: ${e.message}`);
}

// GitHub: each plugin's total, and when its latest release came out.
const githubTotal = {};
const released = {};
/** Downloads of the releases out in the last 30 days: the last 30 days' until a snapshot of then is kept. */
const githubRecent = {};
const recentSince = new Date(Date.now() - 30 * DAY).toISOString();
for (const { id, repo } of plugins) {
  try {
    let total = 0;
    for (let page = 1; page <= 10; page++) {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, { headers: gh });
      if (!r.ok) throw new Error(`releases: HTTP ${r.status}`);
      const releases = await r.json();
      for (const rel of releases) {
        if (rel.draft) continue;
        if (!released[id] && !rel.prerelease) released[id] = rel.published_at;
        for (const a of rel.assets ?? []) {
          if (a.name !== "plugin.nshpkg") continue;
          total += a.download_count;
          if (rel.published_at > recentSince) githubRecent[id] = (githubRecent[id] ?? 0) + a.download_count;
        }
      }
      if (releases.length < 100) break;
    }
    githubTotal[id] = total;
  } catch (e) {
    console.log(`::warning::${id}: ${e.message}`);
  }
}
(history[today] ??= {}).github = githubTotal;

// The mirror: the CDN's logs of each day not counted yet (Qiniu keeps 30).
const PACKAGE = new RegExp(`"GET (?:https?://[^/\\s]+)?${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/repos/([\\w.-]+/[\\w.-]+)/releases/[^/\\s]+/plugin\\.nshpkg(?:\\?\\S*)? HTTP/[\\d.]+" 200 `);
async function mirrorDay(day) {
  const path = "/v2/tune/log/list";
  const r = await fetch(`https://fusion.qiniuapi.com${path}`, {
    method: "POST",
    headers: { Authorization: qbox(path), "Content-Type": "application/json" },
    body: JSON.stringify({ day, domains: domain }),
  });
  const body = await r.json();
  if (body.code !== 200) throw new Error(`logs of ${day}: ${body.error || r.status}`);
  const files = body.data?.[domain] ?? [];
  const counts = {};
  for (const f of files) {
    const gz = await fetch(f.url);
    if (!gz.ok) throw new Error(`${f.name}: HTTP ${gz.status}`);
    const lines = gunzipSync(Buffer.from(await gz.arrayBuffer())).toString("utf8").split("\n");
    for (const line of lines) {
      const m = PACKAGE.exec(line);
      const id = m && byRepo.get(m[1].toLowerCase());
      if (id) counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return { counts, files: files.length };
}
if (s3.key && s3.secret) {
  for (let n = 29; n >= 1; n--) {
    const day = daysBefore(n);
    if (history[day]?.mirror) continue;
    try {
      const { counts, files } = await mirrorDay(day);
      // A day's logs come some hours after it: none yet, try again later.
      if (!files && n === 1) continue;
      (history[day] ??= {}).mirror = counts;
      console.log(`mirror ${day}: ${files} log file(s), ${Object.values(counts).reduce((a, b) => a + b, 0)} download(s)`);
    } catch (e) {
      console.log(`::warning::${e.message}`);
    }
  }
} else {
  console.log("no Qiniu keys: the mirror's downloads are not counted");
}

// The totals.
const days = Object.keys(history).sort();
const since = daysBefore(30);
/** A plugin's GitHub total on the last day kept at or before `day`. */
function githubOn(id, day) {
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i] <= day && history[days[i]].github?.[id] != null) return history[days[i]].github[id];
  }
  return null;
}
const stats = {};
for (const { id } of plugins) {
  let mirrorAll = 0;
  let mirror30 = 0;
  for (const d of days) {
    const n = history[d].mirror?.[id] ?? 0;
    mirrorAll += n;
    if (d > since) mirror30 += n;
  }
  const now = githubTotal[id] ?? githubOn(id, today) ?? 0;
  // No snapshot of 30 days ago yet: the releases out since then.
  const then = githubOn(id, since);
  const github30 = then == null ? (githubRecent[id] ?? 0) : Math.max(0, now - then);
  stats[id] = {
    downloads: now + mirrorAll,
    last30: github30 + mirror30,
    ...(released[id] ? { released: released[id] } : {}),
  };
}
const out = { updated: today, plugins: stats };
console.log(JSON.stringify(out, null, 2));

// Uploaded where atomd reads the registry from.
if (!dry) {
  const work = mkdtempSync(join(tmpdir(), "stats-"));
  const refresh = [];
  for (const [path, value] of [["stats/history.json", history], ["stats.json", out]]) {
    const file = join(work, path.replace("/", "-"));
    writeFileSync(file, JSON.stringify(value));
    execFileSync("aws", ["--endpoint-url", s3.endpoint, "s3", "cp", file, `s3://${s3.bucket}/${prefix}/${path}`,
      "--no-progress", "--content-type", "application/json", "--cache-control", "no-cache, max-age=0"], {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, AWS_ACCESS_KEY_ID: s3.key, AWS_SECRET_ACCESS_KEY: s3.secret, AWS_DEFAULT_REGION: s3.region },
    });
    refresh.push(`${pub}/${path}`);
  }
  const path = "/v2/tune/refresh";
  const r = await fetch(`https://fusion.qiniuapi.com${path}`, {
    method: "POST",
    headers: { Authorization: qbox(path), "Content-Type": "application/json" },
    body: JSON.stringify({ urls: refresh }),
  });
  console.log(`CDN refresh: ${r.status} ${await r.text()}`);
}
