/** @jsxImportSource nsh */
// The book: a folder's notes (or notes picked) as an open book, a spread
// of two pages where there is room, one page where there isn't. A press on
// the right half, →, a swipe or a sideways scroll turns the page forward;
// the left half, ← or the other way turns back. The turn is drawn on the
// GPU (curl.ts). Each chapter opens on a page of its own: its picture,
// title and first words.
//
// Cost: the plugin reads a chapter when it is near (the one open and the
// ones either side); the panel lays each out once for the page size
// (every block measured off screen, then packed into pages by whole
// blocks) and draws the two faces showing. Pictures load for the faces
// shown, a dozen kept.
import { colorScheme, computed, effect, Image, mount, Scroll, Shader, ShaderTransition, signal, Text as NshText, untracked, View } from "nsh";

import { connect, keepState, onDrop, onHeaderPress, onPluginMessage, panelParams, setHeader, t } from "atomd";
import { docText, Empty, radius, uiText } from "atomd/panel";

import type { Block, Run } from "../src/markdown";
import type { Book as BookData, ChapterBody, Source } from "../src/book";
import type { JSX } from "nsh/jsx-runtime";
import { CURL, OVERFLOW, RIBBON } from "./curl";
import { type Measured, paginate } from "./paginate";

const bg = connect<typeof import("../App").api>();

// --- What it shows -------------------------------------------------------

type Kept = { source?: Source; at?: string; pos?: Pos };
/** Where the reader is: a chapter (-1 the cover) and the first block of the
 * face shown first (-1 the chapter's opening page; `LAST` its last page). */
type Pos = { ch: number; at: number };
const LAST = Number.MAX_SAFE_INTEGER;

const kept = (panelParams.state ?? {}) as Kept;
const source = signal<Source | null>(kept.source ?? null);
const pos = signal<Pos>(kept.pos ?? { ch: kept.at ? 0 : -1, at: -1 });
/** A note to open at once the chapters are known. */
let openAt: string | null = kept.at ?? null;

const book = signal<BookData | null>(null);
const failed = signal(false);
const shelf = signal<{ source: Source; title: string }[] | null>(null);
const bodies = signal<Record<string, ChapterBody>>({});
const images = signal<Record<string, string | null>>({});
const contents = signal(false);
const zoom = signal(false);
/** The way the last turn went: 1 forward, -1 back. */
const dir = signal(1);
/** Counts the turns: each one runs the page turn once. */
const turn = signal(0);

// --- Geometry ------------------------------------------------------------

const size = signal({ w: 0, h: 0 });
/** The size, once it stops changing for a moment: pages are laid out again
 * once per resize, not on every frame of it. */
const settled = signal({ w: 0, h: 0 });
let resizing: ReturnType<typeof setTimeout> | undefined;
effect(() => {
  const s = size();
  clearTimeout(resizing);
  if (!untracked(settled).w) settled.set(s);
  else resizing = setTimeout(() => settled.set(s), 160);
});

// --- The look -----------------------------------------------------------------------

// atomd-allow-color: a book's own paper and ink, not the app's theme: cream
// pages on a dark desk in either appearance, the paper a shade dimmer in
// the dark one.
const LOOKS = {
  light: { desk: "#29292b", paper: "#f6f1e6", wash: "#ebe4d4", rule: "#ddd4c1", ink: "#2a2622", soft: "#857d70", edge: "#d9d1bf", cover: "#141414", coverInk: "#f6f1e6", ribbonRgb: { r: 0.42, g: 0.68, b: 0.71 } }, // atomd-allow-color
  dark: { desk: "#1a1a1c", paper: "#e6dfcd", wash: "#d9d1bf", rule: "#cbc2ae", ink: "#26231f", soft: "#7a7366", edge: "#c4bba7", cover: "#0e0e0e", coverInk: "#ebe4d4", ribbonRgb: { r: 0.33, g: 0.57, b: 0.6 } }, // atomd-allow-color
}; // atomd-allow-color
const look = computed(() => LOOKS[colorScheme()]);
/** Book type: the platform's text serif, then CJK serifs. */
const SERIF = "'New York', 'Iowan Old Style', Georgia, 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif";
const serif = { fontFamily: SERIF }; // atomd-allow-color: a book is set in a serif, on purpose

type Geo = { two: boolean; pw: number; ph: number; pad: number; cw: number; ch: number; font: number; key: string };
const FOOT = 28;

const geo = computed<Geo>(() => {
  const { w, h } = settled();
  const compact = w < 600;
  const m = zoom() ? 10 : compact ? 12 : 36;
  const aw = Math.max(0, w - 2 * m);
  // Room below for the ribbon, above for the corner of a turning page.
  const ah = Math.max(0, h - 2 * m - (compact ? 0 : 24));
  const two = w >= 760 && w / Math.max(h, 1) > 1.1;
  let pw: number, ph: number;
  if (two) {
    ph = Math.min(ah, (aw / 2) / 0.7);
    pw = Math.min(aw / 2, ph * 0.78);
  } else if (compact) {
    pw = aw;
    ph = ah;
  } else {
    ph = Math.min(ah, aw / 0.7);
    pw = Math.min(aw, ph * 0.74);
  }
  pw = Math.floor(pw);
  ph = Math.floor(ph);
  const pad = Math.round(Math.max(18, Math.min(56, pw * 0.09)));
  const font = docText(compact ? 16 : 15);
  const cw = Math.max(40, pw - 2 * pad);
  const chh = Math.max(40, ph - 2 * pad - FOOT);
  return { two, pw, ph, pad, cw, ch: chh, font, key: `${two}:${cw}:${chh}:${font}` };
});

// --- The book and its chapters --------------------------------------------

async function loadBook() {
  const s = source();
  if (!s) return;
  try {
    const b = await bg.book(s);
    if (JSON.stringify(untracked(source)) !== JSON.stringify(s)) return;
    book.set(b);
    failed.set(false);
    if (openAt) {
      const ch = b.chapters.findIndex((c) => c.path === openAt);
      openAt = null;
      if (ch >= 0) pos.set({ ch, at: -1 });
    }
    const p = untracked(pos);
    if (p.ch >= b.chapters.length) pos.set({ ch: b.chapters.length ? b.chapters.length - 1 : -1, at: -1 });
    bg.shelve({ source: s, title: b.title }).catch(() => {});
  } catch (e) {
    console.error("book: read", e);
    failed.set(true);
  }
}

async function loadShelf() {
  try {
    shelf.set(await bg.shelf());
  } catch {
    shelf.set([]);
  }
}

effect(() => {
  if (source()) loadBook();
  else loadShelf();
});

// A note of the book changed: read the list again, and the chapters shown.
onPluginMessage((m) => {
  if (!(m && typeof m === "object" && (m as { $changed?: boolean }).$changed)) return;
  bodies.set({});
  laid.clear();
  layouts.set({});
  loadBook();
});

const asked = new Set<string>();
function body(path: string): ChapterBody | undefined {
  const have = bodies()[path];
  if (have || asked.has(path)) return have;
  asked.add(path);
  bg.chapter(path)
    .then((b) => {
      // A few chapters kept: the one open and those either side.
      const near = new Set(nearPaths());
      const next: Record<string, ChapterBody> = {};
      for (const [p, v] of Object.entries(untracked(bodies))) if (near.has(p)) next[p] = v;
      next[path] = b;
      bodies.set(next);
    })
    .catch((e) => console.error("book: chapter", path, e))
    .finally(() => asked.delete(path));
  return undefined;
}

function nearPaths(): string[] {
  const b = untracked(book);
  const ch = untracked(pos).ch;
  if (!b) return [];
  return [ch - 1, ch, ch + 1].filter((n) => n >= 0 && n < b.chapters.length).map((n) => b.chapters[n].path);
}

const IMAGES = 12;
const wanted = new Set<string>();
function image(path: string): string | null | undefined {
  const have = images()[path];
  if (have !== undefined || wanted.has(path)) return have;
  wanted.add(path);
  bg.image(path)
    .then((url) => {
      const all = { ...untracked(images), [path]: url };
      const keys = Object.keys(all);
      for (const k of keys.slice(0, Math.max(0, keys.length - IMAGES))) delete all[k];
      images.set(all);
    })
    .catch(() => images.set({ ...untracked(images), [path]: null }))
    .finally(() => wanted.delete(path));
  return undefined;
}

// --- Pages -----------------------------------------------------------------

/** Each chapter's pages for the page size, by `path@key`. */
const layouts = signal<Record<string, [number, number][]>>({});
const laid = new Set<string>();
const layoutKey = (path: string) => `${path}@${geo().key}`;
const pagesOf = (path: string) => layouts()[layoutKey(path)];

/** The chapter being measured: the open one first, then its neighbours. */
const measuring = computed<{ path: string; body: ChapterBody; key: string } | null>(() => {
  const b = book();
  if (!b || !settled().w) return null;
  const ch = pos().ch;
  for (const n of [ch, ch + 1, ch - 1]) {
    if (n < 0 || n >= b.chapters.length) continue;
    const path = b.chapters[n].path;
    const key = layoutKey(path);
    if (layouts()[key]) continue;
    const got = body(path);
    if (got) return { path, body: got, key };
  }
  return null;
});

/** The faces of chapter `ch` in reading order: its opening page, then its
 * pages (two to a spread: an odd last one gets a blank beside it). */
function faceCount(path: string): number | undefined {
  const pages = pagesOf(path);
  return pages ? 1 + pages.length : undefined;
}
const per = () => (geo().two ? 2 : 1);
function spreadCount(path: string): number | undefined {
  const n = faceCount(path);
  return n === undefined ? undefined : Math.ceil(n / per());
}
/** The spread holding block `at` of a chapter. */
function spreadOf(path: string, at: number): number | undefined {
  const pages = pagesOf(path);
  if (!pages) return undefined;
  let face = 0;
  if (at === LAST) face = pages.length;
  else if (at >= 0) {
    const i = pages.findIndex(([from, to]) => at >= from && at < to);
    face = 1 + (i < 0 ? pages.length - 1 : i);
  }
  return Math.floor(face / per());
}
/** The block a spread begins with (-1 the opening page). */
function atOf(path: string, spread: number): number {
  const pages = pagesOf(path)!;
  const face = spread * per();
  return face === 0 ? -1 : pages[Math.min(face - 1, pages.length - 1)][0];
}

type Face =
  | { k: "cover" }
  | { k: "none" }
  | { k: "blank" }
  | { k: "wait" }
  | { k: "open"; ch: number }
  | { k: "page"; ch: number; n: number };

/** What the spread shown holds, left to right (one face on one page). */
const faces = computed((): Face[] => {
  const b = book();
  const { ch, at } = pos();
  const two = geo().two;
  if (!b) return two ? [{ k: "none" }, { k: "wait" }] : [{ k: "wait" }];
  if (ch < 0) return two ? [{ k: "none" }, { k: "cover" }] : [{ k: "cover" }];
  const path = b.chapters[ch]?.path;
  const s = path ? spreadOf(path, at) : undefined;
  if (s === undefined) return two ? [{ k: "wait" }, { k: "wait" }] : [{ k: "wait" }];
  const total = faceCount(path)!;
  const face = (f: number): Face => (f >= total ? { k: "blank" } : f === 0 ? { k: "open", ch } : { k: "page", ch, n: f - 1 });
  return two ? [face(s * 2), face(s * 2 + 1)] : [face(s)];
});

// --- Turning -----------------------------------------------------------------

// NSH hides a transition's children the moment it starts, and its first
// frame comes back from the GPU a few frames later: for that gap the box
// would be empty (the book blinks). So the pages being left are drawn once
// more under the transition for the gap, and taken away once its frames
// cover them.
const under = signal<Face[] | null>(null);
let lifting: ReturnType<typeof setTimeout> | undefined;
const GAP = 140;

function go(next: Pos, way: number) {
  under.set(untracked(faces));
  clearTimeout(lifting);
  lifting = setTimeout(() => under.set(null), GAP);
  dir.set(way);
  turn.set(turn() + 1);
  pos.set(next);
}

function forward() {
  const b = book();
  if (!b || !b.chapters.length) return;
  const { ch, at } = pos();
  if (ch < 0) return go({ ch: 0, at: -1 }, 1);
  const path = b.chapters[ch].path;
  const s = spreadOf(path, at);
  const n = spreadCount(path);
  if (s === undefined || n === undefined) return;
  if (s + 1 < n) return go({ ch, at: atOf(path, s + 1) }, 1);
  if (ch + 1 < b.chapters.length) go({ ch: ch + 1, at: -1 }, 1);
}

function back() {
  const b = book();
  if (!b) return;
  const { ch, at } = pos();
  if (ch < 0) return;
  const path = b.chapters[ch].path;
  const s = spreadOf(path, at);
  if (s === undefined) return;
  if (s > 0) return go({ ch, at: atOf(path, s - 1) }, -1);
  go(ch === 0 ? { ch: -1, at: -1 } : { ch: ch - 1, at: LAST }, -1);
}

// A chapter entered from its end settles on its last spread once laid out,
// so the place kept is a block, not "the end".
effect(() => {
  const b = book();
  const { ch, at } = pos();
  if (!b || at !== LAST || ch < 0) return;
  const path = b.chapters[ch].path;
  const n = spreadCount(path);
  if (n !== undefined) pos.set({ ch, at: atOf(path, n - 1) });
});

// The tab keeps the book and the place in it.
let keeping: ReturnType<typeof setTimeout> | undefined;
effect(() => {
  const state: Kept = { source: source() ?? undefined, pos: pos() };
  clearTimeout(keeping);
  keeping = setTimeout(() => keepState(state), 300);
});

// --- The tab's bar ---------------------------------------------------------------

effect(() => {
  const b = book();
  const s = source();
  if (!s) {
    setHeader({ crumbs: [{ label: t("shelf.title") }] }).catch(() => {});
    return;
  }
  const { ch, at } = pos();
  let status = "";
  if (b && ch >= 0 && b.chapters[ch]) {
    const path = b.chapters[ch].path;
    const sp = spreadOf(path, at);
    const n = spreadCount(path);
    status = sp !== undefined && n !== undefined
      ? t("status.page", { chapter: b.chapters[ch].title, page: sp + 1, pages: n })
      : b.chapters[ch].title;
  }
  setHeader({
    crumbs: [{ id: "shelf", label: t("shelf.title") }, { label: b?.title || t("book.untitled") }],
    status,
    actions: [
      { id: "back", icon: "chevron-left", tooltip: t("action.back"), disabled: ch < 0 },
      { id: "forward", icon: "chevron-right", tooltip: t("action.forward") },
      { id: "contents", icon: "list", tooltip: t("action.contents"), active: contents() },
      { id: "zoom", icon: zoom() ? "zoom-out" : "zoom-in", tooltip: zoom() ? t("action.zoomOut") : t("action.zoomIn") },
      ...(ch >= 0 ? [{ id: "edit", icon: "edit" as const, tooltip: t("action.edit") }] : []),
    ],
  }).catch(() => {});
});

onHeaderPress((id) => {
  if (id === "shelf") return openBook(null);
  if (id === "back") return back();
  if (id === "forward") return forward();
  if (id === "contents") return contents.set(!contents());
  if (id === "zoom") return zoom.set(!zoom());
  if (id === "edit") {
    const b = book();
    const ch = pos().ch;
    if (b && ch >= 0) bg.open(b.chapters[ch].path).catch(() => {});
  }
});

function openBook(s: Source | null, at?: string) {
  book.set(null);
  bodies.set({});
  contents.set(false);
  openAt = at ?? null;
  dir.set(1);
  turn.set(0);
  pos.set({ ch: at ? 0 : -1, at: -1 });
  source.set(s);
}

onDrop((e) => {
  if (e.kind === "folder" && e.paths[0] !== undefined) return openBook({ folder: e.paths[0] });
  const notes = e.paths.filter((p) => /\.(md|markdown)$/i.test(p));
  if (notes.length) openBook({ paths: notes });
});

// --- Drawing a block ---------------------------------------------------------------

function span(r: Run) {
  const cls = [
    r.b ? "font-semibold" : "",
    r.i ? "italic" : "",
    r.c ? "font-mono" : "",
    r.s ? "line-through" : "",
    r.h ? "bg-primary/20" : "",
    r.l ? "text-primary-text" : "",
  ].join(" ");
  if (r.c) return <NshText class={cls} style={{ backgroundColor: look().wash }}>{r.t}</NshText>;
  return cls.trim() ? <NshText class={cls}>{r.t}</NshText> : r.t;
}

/** The gap after a block, in points: none inside a paragraph cut in pieces. */
function gapAfter(b: Block, font: number): number {
  if ("more" in b && b.more) return 0;
  if (b.k === "li") return font * 0.3;
  if (b.k === "h") return font * 0.45;
  return font * 0.75;
}

function BlockView(props: { b: Block; g: Geo }) {
  const b = props.b;
  const f = props.g.font;
  const lh = f * 1.65;
  const gap = gapAfter(b, f);
  const c = look();
  const text = (runs: Run[], cls = "", size = f, line = lh, color = c.ink) => (
    <NshText class={cls} style={{ ...serif, color, fontSize: size, lineHeight: line }}>{runs.map(span)}</NshText>
  );
  switch (b.k) {
    case "h": {
      const k = [1.5, 1.32, 1.16, 1.06, 1, 1][b.level - 1];
      return (
        <View style={{ paddingTop: f * 0.5 * k, marginBottom: gap }}>
          {text(b.runs, "font-semibold", f * k, f * k * 1.35)}
        </View>
      );
    }
    case "p":
      return <View style={{ marginBottom: gap }}>{text(b.runs)}</View>;
    case "q":
      return (
        <View style={{ borderLeftWidth: 2, borderColor: c.rule, paddingLeft: f * 0.8, marginBottom: gap }}>
          {text(b.runs, "italic", f, lh, c.soft)}
        </View>
      );
    case "li":
      return (
        <View class="flex-row" style={{ paddingLeft: b.depth * f * 1.3, marginBottom: gap }}>
          <NshText style={{ ...serif, color: c.soft, width: f * 1.5, fontSize: f, lineHeight: lh }}>{b.mark}</NshText>
          <View class="flex-1">{text(b.runs)}</View>
        </View>
      );
    case "code":
      return (
        <View
          style={{
            backgroundColor: c.wash,
            paddingHorizontal: f * 0.7,
            paddingTop: b.cont ? 0 : f * 0.5,
            paddingBottom: b.more ? 0 : f * 0.5,
            borderRadius: radius(6),
            marginBottom: gap,
          }}
        >
          <NshText class="font-mono" style={{ color: c.ink, fontSize: f * 0.82, lineHeight: f * 1.3 }}>{b.text}</NshText>
        </View>
      );
    case "img": {
      const h = Math.round(Math.min(props.g.ch * 0.5, props.g.cw * 0.7));
      return (
        <View style={{ height: h, marginBottom: gap }}>
          <Picture path={b.src} />
        </View>
      );
    }
    case "hr":
      return (
        <View class="items-center" style={{ marginBottom: gap }}>
          <NshText style={{ ...serif, color: c.soft, fontSize: f, lineHeight: lh }}>⁂</NshText>
        </View>
      );
  }
}

function Picture(props: { path: string }) {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const url = () => image(props.path);
    return url() ? (
      <Image src={url()!} class="flex-1" style={{ objectFit: "contain" }} />
    ) : (
      <View class="flex-1" style={{ backgroundColor: look().wash, borderRadius: radius(6) }} />
    );
  })()}</>;
}

/** Every block of a chapter laid out at the page's width, unseen; once all
 * have their heights, the chapter is packed into pages. */
function Measurer() {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const job = measuring();
    if (!job) return null;
    const g = untracked(geo);
    const blocks = job.body.blocks;
    if (!blocks.length) {
      queueMicrotask(() => layouts.set({ ...untracked(layouts), [job.key]: [] }));
      return null;
    }
    const heights = new Array<number>(blocks.length).fill(-1);
    let left = blocks.length;
    const done = () => {
      if (laid.has(job.key)) return;
      laid.add(job.key);
      // A block's box holds the gap after it (its margin), so no gap is added.
      const measured: Measured[] = blocks.map((b, n) => ({ height: heights[n], gap: 0, heading: b.k === "h" }));
      layouts.set({ ...untracked(layouts), [job.key]: paginate(measured, g.ch) });
    };
    return (
      <View class="pointer-events-none absolute opacity-0" style={{ left: 0, top: 0, width: g.cw }} accessibilityElementsHidden>
        {blocks.map((b, n) => (
          <View
            onLayout={(e) => {
              if (heights[n] < 0) left--;
              heights[n] = e.bounds.size.height;
              if (left === 0) done();
            }}
          >
            <BlockView b={b} g={g} />
          </View>
        ))}
      </View>
    );
  })()}</>;
}

// --- Faces ------------------------------------------------------------------------

/** The gutter's shade, from the binding (the side of the page `to` is not). */
function gutter(to: "left" | "right"): string {
  const stops = [[0, 0.23], [4, 0.17], [9, 0.115], [18, 0.066], [40, 0.028], [80, 0.009], [140, 0]];
  return `linear-gradient(to ${to}, ${stops.map(([at, a]) => `rgba(0, 0, 0, ${a}) ${at}px`).join(", ")})`; // atomd-allow-color
}

function Paper(props: { side: "left" | "right" | "one"; g: Geo; children?: JSX.Element | (JSX.Element | null)[] | null; foot?: string }) {
  const r = radius(10);
  const corners =
    props.side === "left"
      ? { borderTopLeftRadius: r, borderBottomLeftRadius: r }
      : props.side === "right"
        ? { borderTopRightRadius: r, borderBottomRightRadius: r }
        : { borderRadius: r };
  return (
    <View
      class="overflow-hidden"
      style={{
        backgroundColor: look().paper,
        // The paper darkening into the binding: part of the page, so it
        // turns with it and is there the moment the page is.
        backgroundImage: props.side === "one" ? undefined : gutter(props.side === "left" ? "left" : "right"),
        width: props.g.pw,
        height: props.g.ph,
        ...corners,
      }}
    >
      <View class="flex-1" style={{ padding: props.g.pad, paddingBottom: 0 }}>
        <View class="flex-1 overflow-hidden">{props.children}</View>
        <View class="items-center justify-center" style={{ height: FOOT + props.g.pad * 0.6 }}>
          {props.foot ? (
            <NshText style={{ ...serif, color: look().soft, fontSize: uiText(11), lineHeight: uiText(14) }}>{props.foot}</NshText>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function Cover(props: { g: Geo; side: "right" | "one" }) {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const b = book();
    const g = props.g;
    const r = radius(10);
    return (
      <View
        testID="book-cover"
        class="justify-between"
        style={{ backgroundColor: look().cover, width: g.pw, height: g.ph, padding: g.pad * 1.2, borderTopRightRadius: r, borderBottomRightRadius: r, borderTopLeftRadius: props.side === "one" ? r : radius(3), borderBottomLeftRadius: props.side === "one" ? r : radius(3) }}
      >
        <NshText class="opacity-60" style={{ color: look().coverInk, fontSize: uiText(12), lineHeight: uiText(16), letterSpacing: 2 }}>
          {t("cover.kicker")}
        </NshText>
        <View style={{ gap: g.font * 0.6 }}>
          <NshText class="font-semibold" style={{ ...serif, color: look().coverInk, fontSize: g.font * 2.4, lineHeight: g.font * 2.9 }}>
            {b?.title || t("book.untitled")}
          </NshText>
          <NshText class="opacity-70" style={{ ...serif, color: look().coverInk, fontSize: g.font, lineHeight: g.font * 1.5 }}>
            {t("cover.chapters", { count: b?.chapters.length ?? 0 })}
          </NshText>
        </View>
        <NshText class="opacity-60" style={{ color: look().coverInk, fontSize: uiText(12), lineHeight: uiText(16) }}>
          {t("cover.hint")}
        </NshText>
      </View>
    );
  })()}</>;
}

function Opening(props: { ch: number; g: Geo; side: "left" | "right" | "one" }) {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const b = book()!;
    const info = b.chapters[props.ch];
    const body = bodies()[info.path];
    const g = props.g;
    return (
      <Paper side={props.side} g={g}>
        <View class="flex-1" style={{ gap: g.font * 0.8 }}>
          <NshText style={{ color: look().soft, fontSize: uiText(11), lineHeight: uiText(14), letterSpacing: 1.5 }}>
            {t("chapter.kicker", { n: props.ch + 1 })}
          </NshText>
          {body?.cover ? (
            <View style={{ height: Math.round(g.ch * 0.42) }}>
              <Picture path={body.cover} />
            </View>
          ) : (
            <View style={{ height: Math.round(g.ch * 0.18) }} />
          )}
          <NshText class="font-semibold" style={{ ...serif, color: look().ink, fontSize: g.font * 1.9, lineHeight: g.font * 2.4 }}>
            {body?.title ?? info.title}
          </NshText>
          {body?.lede ? (
            <NshText class="italic" style={{ ...serif, color: look().soft, fontSize: g.font * 0.95, lineHeight: g.font * 1.55 }}>
              {body.lede}
            </NshText>
          ) : null}
          <View class="flex-1" />
          {body ? (
            <NshText style={{ color: look().soft, fontSize: uiText(11), lineHeight: uiText(14) }}>
              {t("chapter.words", { count: body.words })}
            </NshText>
          ) : null}
        </View>
      </Paper>
    );
  })()}</>;
}

function TextPage(props: { ch: number; n: number; g: Geo; side: "left" | "right" | "one" }) {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const path = book()!.chapters[props.ch].path;
    const body = bodies()[path];
    const range = pagesOf(path)?.[props.n];
    return (
      <Paper side={props.side} g={props.g} foot={String(props.n + 1)}>
        {body && range ? body.blocks.slice(range[0], range[1]).map((b) => <BlockView b={b} g={props.g} />) : null}
      </Paper>
    );
  })()}</>;
}

function FaceView(props: { face: Face; g: Geo; side: "left" | "right" | "one" }) {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const f = props.face;
    switch (f.k) {
      case "none":
        return <View style={{ width: props.g.pw, height: props.g.ph }} />;
      case "cover":
        return <Cover g={props.g} side={props.side === "one" ? "one" : "right"} />;
      case "blank":
        return <Paper side={props.side} g={props.g} />;
      case "wait":
        return (
          <Paper side={props.side} g={props.g}>
            <View class="flex-1 items-center justify-center">
              <NshText style={{ color: look().soft, fontSize: uiText(13), lineHeight: uiText(18) }}>{t("book.loading")}</NshText>
            </View>
          </Paper>
        );
      case "open":
        return <Opening ch={f.ch} g={props.g} side={props.side} />;
      case "page":
        return <TextPage ch={f.ch} n={f.n} g={props.g} side={props.side} />;
    }
  })()}</>;
}

// --- Input ---------------------------------------------------------------------------

let swiped = 0;
let touchX: number | null = null;
let wheelAt = 0;
let wheelX = 0;

function onWheel(dx: number, dy: number) {
  // A trackpad's sideways swipe turns one page; a burst of it turns once.
  if (Math.abs(dx) <= Math.abs(dy)) return;
  const now = Date.now();
  if (now - wheelAt > 400) wheelX = 0;
  wheelX += dx;
  if (Math.abs(wheelX) > 60 && now - wheelAt > 450) {
    wheelAt = now;
    wheelX = 0;
    if (dx > 0) forward();
    else back();
  }
}

// --- Contents ---------------------------------------------------------------------------

function Contents() {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const b = book();
    if (!b || !contents()) return null;
    return (
      <>
        <View class="absolute inset-0" focusable={false} onPress={() => contents.set(false)} />
        <View
          testID="book-contents"
          class="absolute bg-popover border border-border"
          style={{ top: 12, right: 12, bottom: 12, width: Math.min(340, size().w - 24), borderRadius: radius(12) }}
        >
          <View style={{ padding: 16, paddingBottom: 8 }}>
            <NshText class="font-semibold text-foreground" style={{ fontSize: uiText(13), lineHeight: uiText(18) }}>{t("action.contents")}</NshText>
          </View>
          <Scroll class="flex-1">
            <View style={{ paddingHorizontal: 8, paddingBottom: 12 }}>
              {b.chapters.map((c, n) => (
                <View
                  testID={`book-chapter-${n}`}
                  class={n === pos().ch ? "bg-accent" : "hover:bg-accent"}
                  style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius(8), gap: 2 }}
                  onPress={() => {
                    contents.set(false);
                    if (n !== pos().ch || pos().at !== -1) go({ ch: n, at: -1 }, n >= pos().ch ? 1 : -1);
                  }}
                >
                  <NshText class="text-foreground line-clamp-2" style={{ fontSize: uiText(13), lineHeight: uiText(18) }}>{c.title}</NshText>
                  <NshText class="text-muted-foreground" style={{ fontSize: uiText(11), lineHeight: uiText(14) }}>{t("chapter.kicker", { n: n + 1 })}</NshText>
                </View>
              ))}
            </View>
          </Scroll>
        </View>
      </>
    );
  })()}</>;
}

// --- The shelf ---------------------------------------------------------------------------

function Shelf() {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    const books = shelf();
    return (
      <Scroll class="flex-1">
        <View style={{ padding: size().w < 600 ? 16 : 32, gap: 16 }}>
          {books?.length ? (
            <>
              <NshText class="text-muted-foreground" style={{ fontSize: uiText(13), lineHeight: uiText(18) }}>{t("shelf.help")}</NshText>
              <View class="flex-row flex-wrap" style={{ gap: 16 }}>
                {books.map((b, n) => (
                  <View
                    testID={`book-shelf-${n}`}
                    class="bg-foreground justify-end hover:opacity-90"
                    style={{ width: 132, height: 180, padding: 14, borderTopRightRadius: radius(10), borderBottomRightRadius: radius(10), borderTopLeftRadius: radius(3), borderBottomLeftRadius: radius(3) }}
                    onPress={() => openBook(b.source)}
                  >
                    <NshText class="font-semibold text-background line-clamp-4" style={{ fontSize: uiText(15), lineHeight: uiText(20) }}>
                      {b.title || t("book.untitled")}
                    </NshText>
                  </View>
                ))}
              </View>
            </>
          ) : (
            // Shown while the shelf loads too: it says what to do either way.
            <Empty title={t("shelf.empty")} text={t("shelf.help")} />
          )}
        </View>
      </Scroll>
    );
  })()}</>;
}

// --- The book ---------------------------------------------------------------------------

/** Past the cover: the edges of the pages under these, and the ribbon. A
 * memo, so they are made again only when it flips, not on every turn. */
const open = computed(() => {
  const fs = faces();
  return !fs.some((f) => f.k === "cover") && fs.some((f) => f.k !== "none");
});

function Spread() {
  // Built again only when the page size changes: the transition must stay
  // the same view across a turn, so it has the picture of the pages before.
  // What changes with a turn is read inside it.
  return <>{(() => {
    const g = geo();
    const width = g.two ? g.pw * 2 : g.pw;
    const r = radius(10);
    return (
      <View class="flex-1 items-center justify-center">
        <View style={{ width, height: g.ph }}>
          {(() =>
            g.two && open() ? (
              // Out from under the book at the binding; the book covers its top.
              <Shader
                source={RIBBON}
                paused
                uniforms={look().ribbonRgb}
                class="pointer-events-none absolute"
                style={{ left: width / 2 - 14, top: g.ph - 10, width: 34, height: 58 }}
              />
            ) : null)()}
          {(() =>
            open() ? (
              <>
                <View class="absolute" style={{ left: g.two ? -4 : 0, right: -4, top: 3, bottom: -4, backgroundColor: look().edge, borderRadius: r }} />
                <View class="absolute" style={{ left: g.two ? -2 : 0, right: -2, top: 1, bottom: -2, backgroundColor: look().wash, borderRadius: r }} />
              </>
            ) : null)()}
          <View class="shadow-xl" style={{ width, height: g.ph, borderRadius: r }}>
            {(() => {
              // The pages being left, for the gap before a turn's first frame.
              const fs = under();
              if (!fs) return null;
              return (
                <View class="pointer-events-none absolute flex-row" style={{ left: 0, top: 0, width, height: g.ph }}>
                  {g.two ? (
                    <>
                      <FaceView face={fs[0]} g={g} side="left" />
                      <FaceView face={fs[1]} g={g} side="right" />
                    </>
                  ) : (
                    <FaceView face={fs[0]} g={g} side="one" />
                  )}
                </View>
              );
            })()}
            <ShaderTransition
              source={CURL}
              value={turn()}
              duration={900}
              maxSampleOffset={OVERFLOW}
              uniforms={{ dir: dir(), two: g.two ? 1 : 0 }}
              style={{ width, height: g.ph }}
            >
              <View class="flex-row" style={{ width, height: g.ph }}>
                {(() => {
                  const fs = faces();
                  return g.two ? (
                    <>
                      <FaceView face={fs[0]} g={g} side="left" />
                      <FaceView face={fs[1]} g={g} side="right" />
                    </>
                  ) : (
                    <FaceView face={fs[0]} g={g} side="one" />
                  );
                })()}
              </View>
            </ShaderTransition>
          </View>
        </View>
      </View>
    );
  })()}</>;
}

function Reader() {
  // Read as one reactive expression: the component itself runs once.
  return <>{(() => {
    if (failed()) return <Empty title={t("book.failed")} />;
    const b = book();
    if (b && !b.chapters.length) return <Empty title={t("book.empty")} text={t("shelf.help")} />;
    return (
      <View
        class="flex-1"
        testID="book-reader"
        onPress={(e) => {
          if (Date.now() - swiped < 400 || contents()) return;
          const w = size().w;
          const third = geo().two ? w / 2 : w / 3;
          if (e.position.x >= w - third) forward();
          else if (e.position.x <= third) back();
        }}
        onWheel={(e) => onWheel(e.delta.x, e.delta.y)}
        onTouchStart={(e) => (touchX = e.nativeEvent.pageX)}
        onTouchEnd={(e) => {
          if (touchX === null) return;
          const dx = e.nativeEvent.pageX - touchX;
          touchX = null;
          if (Math.abs(dx) < 40) return;
          swiped = Date.now();
          if (dx < 0) forward();
          else back();
        }}
      >
        <Spread />
        <Measurer />
      </View>
    );
  })()}</>;
}

function App() {
  return (
    <View
      class={source() ? "flex-1 overflow-hidden" : "flex-1 overflow-hidden bg-muted"}
      style={source() ? { backgroundColor: look().desk } : undefined}
      focusable
      onLayout={(e) => size.set({ w: e.bounds.size.width, h: e.bounds.size.height })}
      onKeyDown={(e) => {
        if (!source()) return;
        if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") forward();
        else if (e.key === "ArrowLeft" || e.key === "PageUp") back();
        else if (e.key === "Escape") contents.set(false);
      }}
    >
      {source() ? <Reader /> : <Shelf />}
      <Contents />
    </View>
  );
}

mount(App);
