// What a book is made of, read in the plugin's background: its chapters (a
// folder's notes, or notes picked), each one's blocks, and the pictures in
// them. Each call reads only what it is asked for.
import { call, vault } from "atomd";

import { type Block, isImage, parse, type Run } from "./markdown";

/** Where a book's chapters come from: a folder's notes (its subfolders'
 * too), or notes picked. */
export type Source = { folder: string } | { paths: string[] };

export type Chapter = { path: string; title: string; mtime: number };
export type Book = { title: string; chapters: Chapter[] };

/** A chapter as pages show it: a picture to open it with, a line under its
 * title, and its blocks. */
export type ChapterBody = {
  path: string;
  title: string;
  /** The vault path of a picture near its start, shown on its opening page. */
  cover: string | null;
  /** Its opening words, under the title. */
  lede: string;
  blocks: Block[];
  words: number;
};

/** The most chapters a book has. */
export const MAX_CHAPTERS = 1000;
/** The largest picture a page shows, in bytes (a panel message holds 1 MB). */
export const MAX_IMAGE = 700 * 1024;

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byPath = (a: Chapter, b: Chapter) => natural.compare(a.path, b.path);

export const sameSource = (a: Source, b: Source) => JSON.stringify(a) === JSON.stringify(b);

export function bookTitle(source: Source): string {
  if ("folder" in source) return source.folder.split("/").pop() || "";
  const first = source.paths[0] ?? "";
  return source.paths.length === 1 ? baseName(first) : (first.split("/").slice(-2, -1)[0] ?? "");
}

const baseName = (path: string) => path.split("/").pop()!.replace(/\.(md|markdown)$/i, "");

export async function readBook(source: Source): Promise<Book> {
  const chapters: Chapter[] = [];
  if ("folder" in source) {
    for await (const row of vault.eachFile({
      where: { and: [{ folder: source.folder }, { field: "markdown", value: true }] },
      select: ["path", "basename", "mtime", "frontmatter"],
      limit: 500,
    })) {
      chapters.push({ path: row.path, title: titleOf(row.frontmatter) ?? row.basename ?? baseName(row.path), mtime: row.mtime ?? 0 });
      if (chapters.length >= MAX_CHAPTERS) break;
    }
    chapters.sort(byPath);
  } else {
    for (const path of source.paths.slice(0, MAX_CHAPTERS)) {
      if (/\.(md|markdown)$/i.test(path)) chapters.push({ path, title: baseName(path), mtime: 0 });
    }
  }
  return { title: bookTitle(source), chapters };
}

function titleOf(frontmatter: Record<string, unknown> | undefined): string | null {
  const t = frontmatter?.title;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

const text = (runs: Run[]) => runs.map((r) => r.t).join("");

export async function readChapter(path: string): Promise<ChapterBody> {
  const file = await vault.read(path);
  const md = file.text ?? "";
  const blocks = parse(md);
  let title = titleOf(frontmatter(md)) ?? baseName(path);
  // A note opening with its title: the chapter's title, said once.
  if (blocks[0]?.k === "h" && blocks[0].level === 1) title = text((blocks.shift() as Extract<Block, { k: "h" }>).runs) || title;
  // A picture among the first blocks opens the chapter.
  let cover: string | null = null;
  const at = blocks.slice(0, 4).findIndex((b) => b.k === "img");
  if (at >= 0) cover = (blocks.splice(at, 1)[0] as Extract<Block, { k: "img" }>).src;
  const first = blocks.find((b) => b.k === "p");
  const lede = first ? clip(text(first.runs), 140) : "";
  // Pictures by vault path, so the panel asks for one by it.
  const links = [...new Set([...(cover ? [cover] : []), ...blocks.flatMap((b) => (b.k === "img" ? [b.src] : []))])];
  const resolved = await resolve(path, links);
  for (const b of blocks) if (b.k === "img") b.src = resolved.get(b.src) ?? "";
  return {
    path,
    title,
    cover: cover ? resolved.get(cover) || null : null,
    lede,
    blocks: blocks.filter((b) => b.k !== "img" || b.src),
    words: countWords(md),
  };
}

function frontmatter(md: string): Record<string, unknown> | undefined {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  const title = m && /^title:\s*["']?(.+?)["']?\s*$/m.exec(m[1]);
  return title ? { title: title[1] } : undefined;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Words as people count them: a CJK character is one, else runs of letters. */
function countWords(md: string): number {
  const cjk = md.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const latin = md.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, " ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return cjk + latin;
}

/** Pictures' links as vault paths, as atomd resolves them from `from`. */
async function resolve(from: string, links: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!links.length) return out;
  const local = links.filter((l) => !/^[a-z]+:/i.test(l));
  try {
    const { links: found } = await call("atomd.vault.resolveLinks", { from, links: local });
    local.forEach((link, n) => {
      const path = found[n]?.path;
      if (path && isImage(path)) out.set(link, path);
    });
  } catch {
    // Without links resolved, a book shows its words.
  }
  return out;
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", svg: "image/svg+xml", avif: "image/avif", heic: "image/heic",
};

/** A picture of the vault as a `data:` URL, or null when it is too large or gone. */
export async function readImage(path: string): Promise<string | null> {
  if (!isImage(path)) return null;
  const stat = await call("atomd.vault.stat", { path });
  if (!stat?.isFile || stat.size > MAX_IMAGE) return null;
  const file = await vault.read(path, "base64");
  const ext = path.split(".").pop()!.toLowerCase();
  return file.data ? `data:${MIME[ext] ?? "application/octet-stream"};base64,${file.data}` : null;
}
