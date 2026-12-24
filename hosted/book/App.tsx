// Book: notes read as a book, a page turned at a time. The panel
// (panels/Book.tsx) draws the pages; this background finds a book's
// chapters, reads each one as it comes up, opens a book from the file
// tree's menus or a note, and keeps the books read lately.
import { call, serve, type CommandContext, commands, vault, workspace } from "atomd";
import "./atomd/assets";

import { readBook, readChapter, readImage, sameSource, type Source } from "./src/book";

/** The books on the shelf (read lately), the latest first. */
const SHELF = 8;
type Shelved = { source: Source; title: string };

async function shelf(): Promise<Shelved[]> {
  try {
    const kept = await call("atomd.storage.get", { key: "shelf", scope: "vault" });
    return Array.isArray(kept) ? (kept as Shelved[]) : [];
  } catch {
    return [];
  }
}

async function shelve(source: Source, title: string) {
  const books = (await shelf()).filter((b) => !sameSource(b.source, source));
  books.unshift({ source, title });
  await call("atomd.storage.set", { key: "shelf", value: books.slice(0, SHELF), scope: "vault" }).catch(() => {});
}

export const api = serve({
  book: (source: Source) => readBook(source),
  chapter: (path: string) => readChapter(path),
  image: (path: string) => readImage(path),
  shelf: () => shelf(),
  shelve: ({ source, title }: Shelved) => shelve(source, title),
  open: (path: string) => workspace.openFile(path),
});

/** What a command was asked on: a folder, notes picked, or the note open
 * (its folder, starting at it). */
function sourceOf(ctx: CommandContext): { source: Source; at?: string } | null {
  if (ctx.menu === "files" && ctx.paths?.length) return { source: { paths: ctx.paths } };
  if (ctx.menu === "file" && ctx.path && !/\.(md|markdown)$/i.test(ctx.path)) return { source: { folder: ctx.path } };
  if (ctx.path && /\.(md|markdown)$/i.test(ctx.path)) {
    // A note at the vault's top is a book of its own, not the whole vault.
    if (!ctx.path.includes("/")) return { source: { paths: [ctx.path] } };
    return { source: { folder: ctx.path.slice(0, ctx.path.lastIndexOf("/")) }, at: ctx.path };
  }
  return null;
}

commands.onInvoked(async (id, ctx) => {
  if (id !== "read") return;
  const what = sourceOf(ctx);
  await call("atomd.view.open", { view: "book", state: what ? { source: what.source, at: what.at } : {} });
});

// A book's notes change (an edit, a sync): its panels read again, once
// for a burst.
let pending: ReturnType<typeof setTimeout> | undefined;
vault.onChanged((batch) => {
  if (!batch.all && !batch.changes.some((c) => c.folder || /\.(md|markdown)$/i.test(c.path) || /\.(md|markdown)$/i.test(c.from ?? ""))) return;
  clearTimeout(pending);
  pending = setTimeout(() => api.changed(), 600);
});
