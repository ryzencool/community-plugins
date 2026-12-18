import { expect, open, test } from "nsh/test";

import en from "../i18n/en.json";

const book = {
  title: "Trip",
  chapters: [
    { path: "Trip/1 Tokyo.md", title: "Tokyo", mtime: 1 },
    { path: "Trip/2 Kyoto.md", title: "Kyoto", mtime: 1 },
  ],
};
const para = (n: number) => ({ k: "p", runs: [{ t: `Paragraph ${n} of the chapter, long enough to take a few lines on a page of a book.` }] });
const chapter = (path: string, title: string) => ({
  path, title, cover: null, lede: "Opening words.", words: 120,
  blocks: Array.from({ length: 30 }, (_, n) => para(n)),
});

/** The plugin's answers, as `serve` gives them. */
function answer(method: string, args: unknown): unknown {
  if (method === "book") return book;
  if (method === "chapter") return chapter(args as string, (args as string).includes("Tokyo") ? "Tokyo" : "Kyoto");
  if (method === "shelf") return [];
  return null;
}

type App = Awaited<ReturnType<typeof open>>;

/** Plays the plugin: answers each ask the panel posted, until `until` holds. */
async function until(app: App, done: () => boolean) {
  const answered = new Set<string>();
  for (let n = 0; n < 200; n++) {
    for (const p of app.host.posts()) {
      const data = (p.data as { data?: { $ask?: string; method: string; args: unknown } })?.data;
      if (p.name !== "atomd.panel.post" || !data?.$ask || answered.has(data.$ask)) continue;
      answered.add(data.$ask);
      await app.host.send("atomd.panel.message", { data: { $re: data.$ask, result: answer(data.method, data.args) } });
    }
    if (done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`never: on screen ${JSON.stringify(app.texts())} posts ${JSON.stringify(app.host.posts().map((p) => p.name + ":" + JSON.stringify(p.data).slice(0, 90)))}`);
}
const shows = (app: App, text: string) => () => app.texts().some((t) => t.includes(text));

test("opens a folder's book on its cover, turns into its first chapter, then its pages", async () => {
  using app = await open("./Book.tsx", {
    host: {
      params: { locale: "en", i18n: { en }, view: "book", leaf: "L1", state: { source: { folder: "Trip" } } },
      handlers: { "atomd.panel.post": null, "atomd.view.setHeader": null, "atomd.view.setState": null },
    },
  });
  await until(app, shows(app, "2 chapters"));
  // The right half turns forward: the first chapter's opening page.
  const reader = app.layout("id:book-reader")!;
  const right = { position: { x: reader.width - 20, y: reader.height / 2 } };
  await app.press("id:book-reader", right);
  await until(app, shows(app, "Opening words."));
  await app.press("id:book-reader", right);
  await until(app, shows(app, "Paragraph 2 of the chapter"));
});
