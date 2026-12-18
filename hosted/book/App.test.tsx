import { expect, open, test } from "nsh/test";
import { fakeAtomd } from "atomd/test";

import { parse, PIECE } from "./src/markdown";
import { paginate } from "./panels/paginate";

test("a folder is a book: its notes in natural order, a chapter titled by its front matter", async () => {
  const atomd = fakeAtomd({
    "Trip/10 Home.md": "Back.",
    "Trip/2 Kyoto.md": "---\ntitle: Kyoto in rain\n---\nTemples.",
    "Trip/1 Tokyo.md": "# Tokyo\n\nArrived.",
    "Trip/photo.png": "",
    "Other.md": "Not in it.",
  });
  using app = await open("./App.tsx", { host: atomd.host });
  const book = (await atomd.ask(app, "book", { folder: "Trip" }, "book")) as { title: string; chapters: { path: string; title: string }[] };
  expect(book.title).toBe("Trip");
  expect(book.chapters.map((c) => c.path)).toEqual(["Trip/1 Tokyo.md", "Trip/2 Kyoto.md", "Trip/10 Home.md"]);
  // The front matter's title names the chapter (the fake vault indexes none, so read it).
  const kyoto = (await atomd.ask(app, "chapter", "Trip/2 Kyoto.md", "book")) as { title: string };
  expect(kyoto.title).toBe("Kyoto in rain");
});

test("a chapter: its opening heading is its title, its words are blocks", async () => {
  const atomd = fakeAtomd({ "Trip/1 Tokyo.md": "# Tokyo\n\nWe **arrived** at [[Narita|the airport]].\n\n- one\n- [x] two\n\n> quiet\n" });
  using app = await open("./App.tsx", { host: atomd.host });
  const ch = (await atomd.ask(app, "chapter", "Trip/1 Tokyo.md", "book")) as { title: string; lede: string; blocks: { k: string }[] };
  expect(ch.title).toBe("Tokyo");
  expect(ch.lede).toBe("We arrived at the airport.");
  expect(ch.blocks.map((b) => b.k)).toEqual(["p", "li", "li", "q"]);
});

test("markdown: inline styles, embeds, code, and long paragraphs cut at sentences", () => {
  const blocks = parse("A *b* `c` ~~d~~ ==e== ![[x.png]] f\n\n```\ncode\n```\n\n![[pic.jpg|300]]\n\n---");
  expect(blocks[0]).toEqual({ k: "p", runs: [{ t: "A " }, { t: "b", i: true }, { t: " " }, { t: "c", c: true }, { t: " " }, { t: "d", s: true }, { t: " " }, { t: "e", h: true }, { t: "  f" }] });
  expect(blocks.slice(1).map((b) => b.k)).toEqual(["code", "img", "hr"]);
  expect(blocks[2]).toEqual({ k: "img", src: "pic.jpg", alt: "" });

  const long = Array.from({ length: 30 }, (_, n) => `Sentence number ${n} goes here.`).join(" ");
  const pieces = parse(long);
  expect(pieces.length > 1).toBe(true);
  for (const p of pieces) expect((p as { runs: { t: string }[] }).runs.map((r) => r.t).join("").length <= PIECE).toBe(true);
  expect(pieces.map((p) => (p as { runs: { t: string }[] }).runs.map((r) => r.t).join("")).join("")).toBe(long);
  expect((pieces[0] as { more?: true }).more).toBe(true);
  expect((pieces[1] as { cont?: true }).cont).toBe(true);
});

test("pages: whole blocks that fit, a heading carried over with what it heads", () => {
  const b = (height: number, heading = false) => ({ height, gap: 0, heading });
  expect(paginate([b(40), b(40), b(40)], 100)).toEqual([[0, 2], [2, 3]]);
  expect(paginate([b(40), b(30, true), b(40)], 100)).toEqual([[0, 1], [1, 3]]);
  expect(paginate([b(250), b(10)], 100)).toEqual([[0, 1], [1, 2]]);
  expect(paginate([], 100)).toEqual([[0, 0]]);
});
