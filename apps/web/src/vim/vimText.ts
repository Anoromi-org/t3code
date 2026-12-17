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

export function clampTextColumn(text: string, column: number): number {
  if (text.length === 0) return 0;
  return Math.max(0, Math.min(column, text.length - 1));
}

export function firstNonWhitespaceColumn(text: string): number {
  const match = /\S/.exec(text);
  return match ? match.index : 0;
}

export function lastTextColumn(text: string): number {
  return Math.max(0, text.length - 1);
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
  const firstCol = Math.min(Math.max(0, start.column), Math.max(0, firstText.length - 1));
  const lastCol = Math.min(Math.max(0, end.column) + 1, lastText.length);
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
  const group = (index: number) => {
    const ch = text[index] ?? "";
    if (/\s/.test(ch)) return 0;
    return big || /[\p{L}\p{N}_]/u.test(ch) ? 1 : 2;
  };
  let index = Math.max(0, column);
  if (direction === 1) {
    if (index >= text.length) return null;
    const current = group(index);
    while (index < text.length && group(index) === current) index += 1;
    while (index < text.length && group(index) === 0) index += 1;
    return index < text.length ? index : null;
  }
  index = Math.min(column - 1, text.length - 1);
  while (index >= 0 && group(index) === 0) index -= 1;
  if (index < 0) return null;
  const current = group(index);
  while (index > 0 && group(index - 1) === current) index -= 1;
  return index;
}
