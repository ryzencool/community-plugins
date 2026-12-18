// Packs a chapter's measured blocks into pages: as many whole blocks as fit,
// each followed by its gap unless it goes on in the next (`more`). O(blocks).

export type Measured = { height: number; gap: number; heading: boolean };

/** Pages as `[from, to)` ranges of block indices. A heading never ends a
 * page (it moves on with what it heads); a block taller than a page gets
 * one of its own. The first page holds `first` points less (the chapter's
 * title above it). */
export function paginate(blocks: Measured[], pageHeight: number, first = 0): [number, number][] {
  const pages: [number, number][] = [];
  let from = 0;
  let used = first;
  for (let n = 0; n < blocks.length; n++) {
    const b = blocks[n];
    if (n > from && used + b.height > pageHeight) {
      let to = n;
      // Carry trailing headings over with what follows them.
      while (to - 1 > from && blocks[to - 1].heading) to--;
      pages.push([from, to]);
      from = to;
      used = 0;
      for (let m = from; m < n; m++) used += blocks[m].height + blocks[m].gap;
    }
    used += b.height + b.gap;
  }
  if (from < blocks.length || pages.length === 0) pages.push([from, blocks.length]);
  return pages;
}
