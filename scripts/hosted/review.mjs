#!/usr/bin/env node
// Decides what a hosted-plugin pull request gets, after its build and tests
// ran (the Hosted check workflow, which runs the plugin's code and so has
// no write token). This runs in the trusted Hosted review workflow: it reads
// the pull request through the API and never runs its code.
//
//   - only hosted/<id>/ of one plugin changed; the registry's rules hold;
//     the id is not one released from its own repo (lib.mjs `independent`);
//   - its version is newer than the one merged; an update comes from the
//     plugin's owner;
//   - the review atomd showed the author (lib.mjs `review`): a first
//     version, new permissions, or network, files, processes, other
//     plugins or atomd's commands go to a maintainer (`needs-review`);
//     the rest is merged once the checks pass (`auto-approved`);
//   - what a reviewer should look at (lib.mjs `scan`), and whether the
//     source digest is the one atomd showed the author.
//
// GitHub:  node scripts/hosted/review.mjs --pr <n> --head <sha> --conclusion <success|failure> [--check check.json] [--dry-run]
//          (GITHUB_TOKEN with pull-requests and contents write, GITHUB_REPOSITORY)
// Offline: node scripts/hosted/review.mjs --local <folder of the plugin> --id <id> --author <login>
//          [--base <folder of the merged version>] [--owner <login>] [--conclusion success] [--digest <shown>]
//          prints the decision as JSON. Run from the registry's root: its
//          plugins.json, keys/ and certs/ are read.
import { existsSync, readFileSync } from "node:fs";
import { digest, grants, independent, LABELS, readTree, review, rules, scan } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);

/** Semver order, as atomd compares (numbers; a pre-release first). */
export function newer(a, b) {
  const parse = (v) => {
    const [core, pre] = v.replace(/^v/, "").split("+")[0].split(/-(.*)/s);
    return [core.split(".").map((n) => BigInt(/^\d+$/.test(n) ? n : "0")), pre];
  };
  const [x, xp] = parse(a);
  const [y, yp] = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length, 3); i++) {
    const d = (x[i] ?? 0n) - (y[i] ?? 0n);
    if (d !== 0n) return d > 0n;
  }
  if (xp === yp) return false;
  if (xp === undefined) return true;
  if (yp === undefined) return false;
  return xp > yp;
}

/** The decision for one pull request. */
export function decide({ changed, id, files, baseFiles, author, owner, conclusion, shownDigest, check, taken }) {
  const problems = [];
  const notes = [];
  const outside = changed.filter((p) => !p.startsWith(`hosted/${id}/`));
  if (outside.length) problems.push(`only hosted/${id}/ may change in this pull request, not: ${outside.slice(0, 10).join(", ")}`);
  const { problems: broken, manifest, nsh } = rules(id, files);
  problems.push(...broken);
  if (taken) problems.push(taken);
  const base = baseFiles?.length ? rules(id, baseFiles) : null;
  if (manifest && base?.manifest && !newer(manifest.version, base.manifest.version)) {
    problems.push(`version ${manifest.version} must be newer than the merged ${base.manifest.version}`);
  }
  let ownerOk = true;
  if (owner && author && owner.toLowerCase() !== author.toLowerCase()) {
    ownerOk = false;
    notes.push(`${id} is ${owner}'s: an update from ${author} needs a maintainer`);
  }
  const sum = digest(files);
  if (shownDigest && shownDigest !== sum) notes.push(`the source digest is ${sum}, atomd showed the author ${shownDigest} (changed since it was sent)`);
  const looked = scan(files, manifest);
  notes.push(...looked);
  for (const d of check ?? []) {
    if (d.code === "capability/grant") notes.push(`declared but not used in the code: ${d.message}`);
  }
  const r = review(nsh?.capabilities ?? {}, base ? (base.nsh?.capabilities ?? {}) : null);
  let labels;
  let merge = false;
  if (conclusion !== "success" || problems.length) labels = [LABELS.checksFailed];
  else if (r.automatic && ownerOk && looked.length === 0 && (!shownDigest || shownDigest === sum)) {
    labels = [LABELS.autoApproved];
    merge = true;
  } else labels = [LABELS.needsReview];
  const lines = [
    "<!-- hosted-review -->",
    `### ${id} ${manifest?.version ?? "?"}`,
    "",
    `- Build and tests: ${conclusion === "success" ? "passed" : "**failed** (see the Hosted check run)"}`,
    `- Source digest: \`${sum}\`${shownDigest ? (shownDigest === sum ? " (as atomd showed the author)" : " (**differs** from what atomd showed)") : ""}`,
    `- Permissions: ${grants(nsh?.capabilities ?? {}).map((g) => `\`${g}\``).join(", ") || "none"}`,
    `- Review: ${merge ? "automatic: merged" : r.reasons.length ? `a maintainer (${r.reasons.join("; ")})` : "a maintainer"}`,
  ];
  if (problems.length) lines.push("", "**To fix:**", ...problems.map((p) => `- ${p}`));
  if (notes.length) lines.push("", "**For the reviewer:**", ...notes.map((n) => `- ${n}`));
  return { id, version: manifest?.version, labels, merge, problems, notes, review: r, digest: sum, comment: lines.join("\n") };
}

// --- Offline -------------------------------------------------------------------

if (opt("--local")) {
  const files = readTree(opt("--local"));
  const id = opt("--id");
  const plugins = existsSync("plugins.json") ? JSON.parse(readFileSync("plugins.json", "utf8")) : [];
  const out = decide({
    changed: files.map((f) => `hosted/${id}/${f.path}`),
    id,
    files,
    baseFiles: opt("--base") ? readTree(opt("--base")) : null,
    author: opt("--author"),
    owner: opt("--owner"),
    conclusion: opt("--conclusion") ?? "success",
    shownDigest: opt("--digest"),
    taken: independent(id, plugins, existsSync),
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

// --- GitHub --------------------------------------------------------------------

if (!opt("--pr")) {
  console.error("usage: review.mjs --pr <n> --head <sha> --conclusion <c> | --local <dir> --id <id> --author <login>");
  process.exit(2);
}
const repo = process.env.GITHUB_REPOSITORY;
const dry = args.includes("--dry-run");
const headers = { "User-Agent": "atomd-community-plugins", Accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
async function api(method, path, body) {
  const r = await fetch(`https://api.github.com${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (!r.ok && r.status !== 404) throw new Error(`${method} ${path}: HTTP ${r.status} ${await r.text()}`);
  return r.status === 404 ? null : r.status === 204 ? {} : r.json();
}
async function tree(sha, prefix) {
  const t = await api("GET", `/repos/${repo}/git/trees/${sha}?recursive=1`);
  const out = [];
  for (const e of t?.tree ?? []) {
    if (e.type !== "blob" || !e.path.startsWith(prefix)) continue;
    const blob = await api("GET", `/repos/${repo}/git/blobs/${e.sha}`);
    out.push({ path: e.path.slice(prefix.length), bytes: Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8") });
  }
  return out.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

const number = Number(opt("--pr"));
const pr = await api("GET", `/repos/${repo}/pulls/${number}`);
if (!pr || pr.state !== "open") process.exit(0);
// The run that checked it must have checked what is there now.
if (pr.head.sha !== opt("--head")) {
  console.log(`#${number} moved on since ${opt("--head")}: its next run decides`);
  process.exit(0);
}
const changed = [];
for (let page = 1; page <= 30; page++) {
  const batch = await api("GET", `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
  changed.push(...batch.map((f) => f.filename));
  if (batch.length < 100) break;
}
const ids = [...new Set(changed.filter((p) => p.startsWith("hosted/")).map((p) => p.split("/")[1]))];
if (ids.length !== 1) {
  if (ids.length) console.log(`#${number}: ${ids.length} hosted plugins in one pull request`);
  // Not a hosted plugin's submission (or several): the usual review.
  process.exit(0);
}
const id = ids[0];
const files = await tree(pr.head.sha, `hosted/${id}/`);
const baseRef = await api("GET", `/repos/${repo}/git/ref/heads/${pr.base.ref}`);
const baseFiles = await tree(baseRef.object.sha, `hosted/${id}/`);
const listedJson = await api("GET", `/repos/${repo}/contents/plugins.json?ref=${baseRef.object.sha}`);
const listed = JSON.parse(Buffer.from(listedJson.content, "base64").toString("utf8"));
const owner = listed.find((p) => p.id === id)?.hosted?.owner;
const baseTree = await api("GET", `/repos/${repo}/git/trees/${baseRef.object.sha}?recursive=1`);
const basePaths = new Set((baseTree?.tree ?? []).map((e) => e.path));
const shownDigest = /<!-- atomd-publish (\{.*?\}) -->/s.exec(pr.body ?? "")?.[1];
let check = [];
if (opt("--check")) {
  try { check = JSON.parse(readFileSync(opt("--check"), "utf8")); } catch {}
}
const out = decide({
  changed,
  id,
  files,
  baseFiles,
  author: pr.user.login,
  owner,
  conclusion: opt("--conclusion"),
  shownDigest: shownDigest ? JSON.parse(shownDigest).digest : undefined,
  check: Array.isArray(check) ? check : [],
  taken: independent(id, listed, (path) => basePaths.has(path)),
});
console.log(JSON.stringify({ ...out, comment: undefined }, null, 2));
if (dry) process.exit(0);

// Labels: ours replaced, a maintainer's kept.
const ours = [LABELS.checksFailed, LABELS.needsReview, LABELS.autoApproved];
for (const l of pr.labels.map((l) => l.name).filter((n) => ours.includes(n) && !out.labels.includes(n))) {
  await api("DELETE", `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(l)}`);
}
await api("POST", `/repos/${repo}/issues/${number}/labels`, { labels: out.labels });
const comments = await api("GET", `/repos/${repo}/issues/${number}/comments?per_page=100`);
const mine = comments.find((c) => c.body?.startsWith("<!-- hosted-review -->"));
if (mine) await api("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body: out.comment });
else await api("POST", `/repos/${repo}/issues/${number}/comments`, { body: out.comment });
if (out.merge) {
  await api("PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: "squash", sha: pr.head.sha, commit_title: `${id} ${out.version} (#${number})` });
  // A merge by this workflow's token starts no push workflow: start the release.
  await api("POST", `/repos/${repo}/actions/workflows/hosted-publish.yml/dispatches`, { ref: pr.base.ref });
}
