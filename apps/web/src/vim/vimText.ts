export interface VimTextPosition {
  readonly block: number;
  readonly column: number;
}

export function orderedTextPositions(
  a: VimTextPosition,
  b: VimTextPosition,
): readonly [VimTextPosition, VimTextPosition] {
  return a.block < b.block || (a.block === b.block && a.column <= b.column) ? [a, b] : [b, a];
}

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const NON_SIMPLE_ASCII_RE = /[\r\u0080-\uffff]/;

let cachedGraphemeText: string | null = null;
let cachedGraphemeStarts: ReadonlyArray<number> = [];

function isSimpleAscii(text: string): boolean {
  return !NON_SIMPLE_ASCII_RE.test(text);
}

function graphemeStarts(text: string): ReadonlyArray<number> {
  if (text.length === 0) return [];
  if (cachedGraphemeText === text) return cachedGraphemeStarts;
  let starts: number[];
  if (graphemeSegmenter !== null) {
    starts = [];
    for (const segment of graphemeSegmenter.segment(text)) {
      starts.push(segment.index);
    }
  } else {
    starts = [];
    for (let i = 0; i < text.length;) {
      starts.push(i);
      const code = text.codePointAt(i) ?? 0;
      i += code > 0xffff ? 2 : 1;
    }
  }
  cachedGraphemeText = text;
  cachedGraphemeStarts = starts;
  return starts;
}

/** Largest index `i` in `starts` with `starts[i] <= clamped`. */
function findGraphemeIndex(starts: ReadonlyArray<number>, clamped: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** UTF-16 start offset of the grapheme containing `offset`. */
function graphemeStart(text: string, offset: number): number {
  if (text.length === 0) return 0;
  const clamped = Math.max(0, Math.min(offset, text.length - 1));
  if (isSimpleAscii(text)) return clamped;
  const starts = graphemeStarts(text);
  return starts[findGraphemeIndex(starts, clamped)]!;
}

/** Exclusive UTF-16 end offset of the grapheme starting at (or containing) `offset`. */
export function graphemeEnd(text: string, offset: number): number {
  if (text.length === 0) return 0;
  const clamped = Math.max(0, Math.min(offset, text.length - 1));
  if (isSimpleAscii(text)) return clamped + 1;
  const starts = graphemeStarts(text);
  const idx = findGraphemeIndex(starts, clamped);
  return starts[idx + 1] ?? text.length;
}

/** Moves `delta` grapheme clusters left or right from `column`, returning a UTF-16 start offset. */
export function stepGraphemeColumn(text: string, column: number, delta: number): number {
  if (text.length === 0) return 0;
  const clamped = Math.max(0, Math.min(column, text.length - 1));
  if (isSimpleAscii(text)) return Math.max(0, Math.min(clamped + delta, text.length - 1));
  const starts = graphemeStarts(text);
  const idx = findGraphemeIndex(starts, clamped);
  const nextIdx = Math.max(0, Math.min(idx + delta, starts.length - 1));
  return starts[nextIdx]!;
}

export function clampTextColumn(text: string, column: number): number {
  if (text.length === 0) return 0;
  return graphemeStart(text, column);
}

export function firstNonWhitespaceColumn(text: string): number {
  const match = /\S/.exec(text);
  return match ? graphemeStart(text, match.index) : 0;
}

export function lastTextColumn(text: string): number {
  if (text.length === 0) return 0;
  return graphemeStart(text, text.length - 1);
}

export function selectedBlockCharacters(
  blockTexts: ReadonlyArray<string>,
  a: VimTextPosition,
  b: VimTextPosition,
  separator = "\n",
): string {
  if (blockTexts.length === 0) return "";
  const [start, end] = orderedTextPositions(a, b);
  const startBlock = Math.max(0, Math.min(start.block, blockTexts.length - 1));
  const endBlock = Math.max(0, Math.min(end.block, blockTexts.length - 1));
  const slice = blockTexts.slice(startBlock, endBlock + 1);
  if (slice.length === 0) return "";
  const firstText = slice[0]!;
  const lastText = slice[slice.length - 1]!;
  const firstCol = clampTextColumn(firstText, start.column);
  const lastCol =
    lastText.length === 0 ? 0 : graphemeEnd(lastText, clampTextColumn(lastText, end.column));
  if (slice.length === 1) {
    return firstText.slice(firstCol, lastCol);
  }
  const parts = [...slice];
  parts[0] = firstText.slice(firstCol);
  parts[parts.length - 1] = lastText.slice(0, lastCol);
  return parts.join(separator);
}

export function wordColumn(
  text: string,
  column: number,
  direction: 1 | -1,
  big: boolean,
): number | null {
  if (text.length === 0) return null;
  if (isSimpleAscii(text)) {
    const groupAtAscii = (index: number) => {
      const code = text.charCodeAt(index);
      if (code === 32 || code === 9 || code === 10 || code === 11 || code === 12) return 0;
      if (
        big ||
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95
      ) {
        return 1;
      }
      return 2;
    };
    if (direction === 1) {
      if (column >= text.length) return null;
      let idx = Math.max(0, column);
      const current = groupAtAscii(idx);
      while (idx < text.length && groupAtAscii(idx) === current) idx += 1;
      while (idx < text.length && groupAtAscii(idx) === 0) idx += 1;
      return idx < text.length ? idx : null;
    }
    let idx = Math.min(column - 1, text.length - 1);
    while (idx >= 0 && groupAtAscii(idx) === 0) idx -= 1;
    if (idx < 0) return null;
    const current = groupAtAscii(idx);
    while (idx > 0 && groupAtAscii(idx - 1) === current) idx -= 1;
    return idx;
  }
  const starts = graphemeStarts(text);
  if (starts.length === 0) return null;
  const groupAt = (graphemeIndex: number) => {
    const start = starts[graphemeIndex]!;
    const end = starts[graphemeIndex + 1] ?? text.length;
    const cluster = text.slice(start, end);
    if (/^\s/u.test(cluster)) return 0;
    return big || /^[\p{L}\p{N}_]/u.test(cluster) ? 1 : 2;
  };
  const clamped = Math.max(0, Math.min(column, text.length - 1));
  let graphemeIndex = findGraphemeIndex(starts, clamped);
  if (direction === 1) {
    if (column >= text.length) return null;
    const current = groupAt(graphemeIndex);
    while (graphemeIndex < starts.length && groupAt(graphemeIndex) === current) {
      graphemeIndex += 1;
    }
    while (graphemeIndex < starts.length && groupAt(graphemeIndex) === 0) {
      graphemeIndex += 1;
    }
    return graphemeIndex < starts.length ? starts[graphemeIndex]! : null;
  }
  let idx = column <= 0 ? -1 : column >= text.length ? starts.length - 1 : graphemeIndex - 1;
  while (idx >= 0 && groupAt(idx) === 0) idx -= 1;
  if (idx < 0) return null;
  const current = groupAt(idx);
  while (idx > 0 && groupAt(idx - 1) === current) idx -= 1;
  return starts[idx]!;
}
