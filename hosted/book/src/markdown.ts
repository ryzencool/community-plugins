// A note as a book prints it: blocks of styled runs, in the order they read.
// Pure and linear in the note's length; runs in the plugin's background.
//
// Paragraphs, quotes and code are cut into pieces a page can end between
// (`more`: the piece goes on in the next one, with no gap between them), so
// the panel packs pages by whole blocks and never measures a line.

/** A stretch of text in one style. */
export type Run = {
  t: string;
  b?: true; // bold
  i?: true; // italic
  c?: true; // inline code
  s?: true; // struck through
  h?: true; // highlighted
  l?: true; // a link (shown, not followed)
};

export type Block =
  | { k: "h"; level: number; runs: Run[] }
  | { k: "p"; runs: Run[]; more?: true; cont?: true }
  | { k: "q"; runs: Run[]; more?: true; cont?: true }
  | { k: "li"; depth: number; mark: string; runs: Run[] }
  | { k: "code"; text: string; more?: true; cont?: true }
  | { k: "img"; src: string; alt: string }
  | { k: "hr" };

/** The longest piece of a paragraph a page breaks between, in characters. */
export const PIECE = 180;
/** The most lines of code in one piece. */
const CODE_LINES = 12;
/** The most blocks one note gives: a page turner, not an archive. */
export const MAX_BLOCKS = 4000;

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i;

export const isImage = (path: string) => IMAGE.test(path.split(/[?#|]/)[0]);

export function parse(md: string): Block[] {
  const out: Block[] = [];
  const lines = stripFrontmatter(md).replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  let para: string[] = [];
  let quote: string[] = [];

  const flushPara = () => {
    if (para.length) pieces(out, "p", inline(para.join(" ")));
    para = [];
  };
  const flushQuote = () => {
    if (quote.length) pieces(out, "q", inline(quote.join(" ")));
    quote = [];
  };
  const flush = () => { flushPara(); flushQuote(); };

  for (let n = 0; n < lines.length && out.length < MAX_BLOCKS; n++) {
    const line = lines[n];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (n++; n < lines.length && !lines[n].trimStart().startsWith(fence[1]); n++) code.push(lines[n]);
      codePieces(out, code);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) { flush(); continue; }
    if (/^(\*\s*){3,}$|^(-\s*){3,}$|^(_\s*){3,}$/.test(trimmed)) { flush(); out.push({ k: "hr" }); continue; }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(trimmed);
    if (h) { flush(); out.push({ k: "h", level: h[1].length, runs: inline(h[2]) }); continue; }
    const img = standaloneImage(trimmed);
    if (img) { flush(); out.push(img); continue; }
    const q = /^>\s?(.*)$/.exec(trimmed);
    if (q) {
      flushPara();
      const body = q[1].replace(/^\[!\w+\][+-]?\s*/, ""); // a callout's head reads as its title
      if (body) quote.push(body);
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (li) {
      flush();
      const depth = Math.min(4, Math.floor(li[1].replace(/\t/g, "  ").length / 2));
      const task = li[3] ? (/[xX]/.test(li[3]) ? "☑" : "☐") : null;
      const mark = task ?? (/\d/.test(li[2]) ? li[2].replace(")", ".") : "•");
      out.push({ k: "li", depth, mark, runs: inline(li[4]) });
      continue;
    }
    if (/^\|.*\|$/.test(trimmed)) {
      // A table reads as its rows, cells apart; its rule line goes.
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
      flush();
      pieces(out, "p", inline(trimmed.slice(1, -1).split("|").map((c) => c.trim()).join("  ·  ")));
      continue;
    }
    flushQuote();
    para.push(trimmed);
  }
  flush();
  return out.length > MAX_BLOCKS ? out.slice(0, MAX_BLOCKS) : out;
}

function stripFrontmatter(md: string): string {
  if (!md.startsWith("---")) return md;
  const end = md.indexOf("\n---", 3);
  return end < 0 ? md : md.slice(md.indexOf("\n", end + 4) + 1 || md.length);
}

function standaloneImage(line: string): Block | null {
  let m = /^!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(line);
  if (m && isImage(m[1])) return { k: "img", src: m[1].trim(), alt: m[2] && !/^\d+(x\d+)?$/.test(m[2]) ? m[2] : "" };
  m = /^!\[([^\]]*)\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)$/.exec(line);
  if (m) return { k: "img", src: decodeURI(m[2]), alt: m[1].replace(/\|\d+(x\d+)?$/, "") };
  return null;
}

/** Cuts runs into pieces of at most `PIECE` characters at sentence ends
 * (else at a space, else anywhere). */
function pieces(out: Block[], k: "p" | "q", runs: Run[]) {
  const text = runs.map((r) => r.t).join("");
  if (!text.trim()) return;
  if (text.length <= PIECE) { out.push({ k, runs }); return; }
  const cuts: number[] = [];
  let from = 0;
  while (text.length - from > PIECE) {
    const window = text.slice(from, from + PIECE);
    let at = -1;
    for (const re of [/[.!?。！？…；;][”"’')）]*\s*/g, /[,，、:：]\s*/g, /\s+/g]) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(window))) if (m.index + m[0].length >= PIECE / 3) at = m.index + m[0].length;
      if (at > 0) break;
    }
    from += at > 0 ? at : PIECE;
    cuts.push(from);
  }
  const parts = splitRuns(runs, cuts);
  parts.forEach((part, n) => {
    const b: Block = { k, runs: part };
    if (n > 0) (b as { cont?: true }).cont = true;
    if (n < parts.length - 1) (b as { more?: true }).more = true;
    out.push(b);
  });
}

function splitRuns(runs: Run[], cuts: number[]): Run[][] {
  const parts: Run[][] = [[]];
  let pos = 0;
  let next = 0;
  for (const run of runs) {
    let t = run.t;
    while (next < cuts.length && pos + t.length > cuts[next]) {
      const at = cuts[next] - pos;
      if (at > 0) parts[parts.length - 1].push({ ...run, t: t.slice(0, at) });
      parts.push([]);
      t = t.slice(at);
      pos = cuts[next];
      next++;
    }
    if (t) parts[parts.length - 1].push({ ...run, t });
    pos += t.length;
  }
  return parts.filter((p) => p.length);
}

function codePieces(out: Block[], lines: string[]) {
  if (!lines.length) return;
  for (let n = 0; n < lines.length; n += CODE_LINES) {
    const b: Block = { k: "code", text: lines.slice(n, n + CODE_LINES).join("\n") };
    if (n > 0) b.cont = true;
    if (n + CODE_LINES < lines.length) b.more = true;
    out.push(b);
  }
}

type Style = Omit<Run, "t">;
const MARKS: [string, keyof Style][] = [["**", "b"], ["__", "b"], ["~~", "s"], ["==", "h"], ["*", "i"], ["_", "i"]];

/** A line's inline Markdown as runs: emphasis, code, links and wikilinks
 * shown by their text, embeds and footnotes left out. */
export function inline(src: string, style: Style = {}): Run[] {
  const runs: Run[] = [];
  const push = (t: string, s: Style) => {
    if (!t) return;
    const last = runs[runs.length - 1];
    if (last && sameStyle(last, s)) last.t += t;
    else runs.push({ t, ...s });
  };
  let n = 0;
  let plain = "";
  const flush = () => { push(plain, style); plain = ""; };
  outer: while (n < src.length) {
    const rest = src.slice(n);
    let m: RegExpExecArray | null;
    if (rest[0] === "\\" && rest.length > 1) { plain += rest[1]; n += 2; continue; }
    if ((m = /^`([^`]+)`/.exec(rest))) { flush(); push(m[1], { ...style, c: true }); n += m[0].length; continue; }
    if ((m = /^!\[\[[^\]]*\]\]|^!\[[^\]]*\]\([^)]*\)|^\[\^[^\]]+\]/.exec(rest))) { n += m[0].length; continue; }
    if ((m = /^\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/.exec(rest))) {
      flush();
      push(m[3] ?? (m[1] ? m[1].split("/").pop()! : m[2] ?? ""), { ...style, l: true });
      n += m[0].length;
      continue;
    }
    if ((m = /^\[([^\]]+)\]\([^)]*\)/.exec(rest))) {
      flush();
      for (const r of inline(m[1], { ...style, l: true })) push(r.t, r);
      n += m[0].length;
      continue;
    }
    if ((m = /^<\/?[a-zA-Z][^>]*>/.exec(rest))) { n += m[0].length; continue; }
    for (const [mark, key] of MARKS) {
      if (!rest.startsWith(mark) || style[key]) continue;
      const close = rest.indexOf(mark, mark.length + 1);
      if (close < 0 || /\s/.test(rest[mark.length])) continue;
      // `_` inside a word (snake_case) is no emphasis.
      if (mark[0] === "_" && n > 0 && /\w/.test(src[n - 1])) continue;
      flush();
      for (const r of inline(rest.slice(mark.length, close), { ...style, [key]: true })) push(r.t, r);
      n += close + mark.length;
      continue outer;
    }
    plain += rest[0];
    n++;
  }
  flush();
  return runs;
}

function sameStyle(a: Style, b: Style) {
  return a.b === b.b && a.i === b.i && a.c === b.c && a.s === b.s && a.h === b.h && a.l === b.l;
}
