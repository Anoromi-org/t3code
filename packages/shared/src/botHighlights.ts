import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_HIGHLIGHT_SNIPPET_MAX_LENGTH,
  botHighlightId,
  type OrchestrationV2BotHighlight,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";

export interface BotHighlightBlock {
  readonly index: number;
  /** The highlighted markdown body without its marker comments. */
  readonly text: string;
  /** Compact plain-text snippet for OS/mobile notifications. */
  readonly snippet: string;
  /** Full normalized plain text for citation auto-clear matching. */
  readonly matchText: string;
}

export type BotHighlightSegment =
  | { readonly kind: "plain"; readonly text: string }
  | ({ readonly kind: "highlight" } & BotHighlightBlock);

export interface ParsedBotHighlights {
  readonly segments: ReadonlyArray<BotHighlightSegment>;
  readonly highlights: ReadonlyArray<BotHighlightBlock>;
  readonly hadMarkers: boolean;
}

type MarkerKind = "open" | "close" | "legacy";

interface CodeRange {
  readonly start: number;
  readonly end: number;
}

interface MarkerMatch {
  readonly kind: MarkerKind;
  readonly start: number;
  readonly end: number;
  /** Expanded span that swallows a standalone marker line's trailing newline when appropriate. */
  readonly stripStart: number;
  readonly stripEnd: number;
}

const MARKER_PATTERN = /<!--\s*(?:(t3:highlight)|(\/t3:highlight)|(t3:item\b[\s\S]*?))\s*-->/gi;
const FENCE_OPEN_PATTERN = /^[ \t]{0,3}(?:>[ \t]*)*(`{3,}|~{3,})([^\r\n]*)$/;
const IMAGE_MARKDOWN_PATTERN = /!\[([^\]]*)\]\([^)]+\)/g;

function findCodeRanges(source: string): ReadonlyArray<CodeRange> {
  const ranges: CodeRange[] = [];
  let offset = 0;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let fenceStart = 0;

  while (offset <= source.length) {
    let lineEnd = offset;
    while (lineEnd < source.length && source[lineEnd] !== "\n" && source[lineEnd] !== "\r") {
      lineEnd += 1;
    }
    const nextOffset =
      lineEnd >= source.length
        ? source.length + 1
        : source[lineEnd] === "\r" && source[lineEnd + 1] === "\n"
          ? lineEnd + 2
          : lineEnd + 1;
    const line = source.slice(offset, lineEnd);

    if (fenceChar !== null) {
      const closeMatch = /^[ \t]{0,3}(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch !== null &&
        closeMatch[1]![0] === fenceChar &&
        closeMatch[1]!.length >= fenceLen
      ) {
        ranges.push({ start: fenceStart, end: lineEnd });
        fenceChar = null;
        fenceLen = 0;
      }
    } else {
      const openMatch = FENCE_OPEN_PATTERN.exec(line);
      if (openMatch !== null) {
        const marker = openMatch[1]!;
        const info = openMatch[2] ?? "";
        if (marker[0] === "~" || !info.includes("`")) {
          fenceChar = marker[0] as "`" | "~";
          fenceLen = marker.length;
          fenceStart = offset;
        }
      }
    }

    offset = nextOffset;
  }

  if (fenceChar !== null) {
    ranges.push({ start: fenceStart, end: source.length });
  }

  // Also skip inline code spans outside fenced blocks.
  const fencedCount = ranges.length;
  const inFence = (index: number) => {
    for (let i = 0; i < fencedCount; i += 1) {
      const range = ranges[i]!;
      if (index >= range.start && index < range.end) return range;
    }
    return null;
  };

  let pos = 0;
  while (pos < source.length) {
    const tick = source.indexOf("`", pos);
    if (tick < 0) break;
    const fence = inFence(tick);
    if (fence !== null) {
      pos = fence.end;
      continue;
    }
    let ticks = 1;
    while (tick + ticks < source.length && source[tick + ticks] === "`") ticks += 1;
    const delim = "`".repeat(ticks);
    let searchFrom = tick + ticks;
    let close = -1;
    while (searchFrom < source.length) {
      const candidate = source.indexOf(delim, searchFrom);
      if (candidate < 0) break;
      const candidateFence = inFence(candidate);
      if (candidateFence !== null) {
        searchFrom = candidateFence.end;
        continue;
      }
      const beforeOk = candidate === tick + ticks || source[candidate - 1] !== "`";
      const afterOk = source[candidate + ticks] !== "`";
      if (beforeOk && afterOk) {
        close = candidate;
        break;
      }
      searchFrom = candidate + 1;
    }
    if (close < 0) {
      pos = tick + ticks;
      continue;
    }
    ranges.push({ start: tick, end: close + ticks });
    pos = close + ticks;
  }

  return ranges;
}

function insideAnyRange(index: number, ranges: ReadonlyArray<CodeRange>): boolean {
  for (const range of ranges) {
    if (index >= range.start && index < range.end) return true;
  }
  return false;
}

function expandStandaloneMarkerSpan(
  source: string,
  start: number,
  end: number,
): { readonly stripStart: number; readonly stripEnd: number } {
  let lineStart = start;
  while (lineStart > 0 && (source[lineStart - 1] === " " || source[lineStart - 1] === "\t")) {
    lineStart -= 1;
  }
  const atLineStart =
    lineStart === 0 || source[lineStart - 1] === "\n" || source[lineStart - 1] === "\r";

  let lineEnd = end;
  while (lineEnd < source.length && (source[lineEnd] === " " || source[lineEnd] === "\t")) {
    lineEnd += 1;
  }
  const atLineEnd =
    lineEnd === source.length || source[lineEnd] === "\n" || source[lineEnd] === "\r";

  if (!atLineStart || !atLineEnd) {
    return { stripStart: start, stripEnd: end };
  }

  if (lineEnd < source.length) {
    const afterNewline =
      source[lineEnd] === "\r" && source[lineEnd + 1] === "\n" ? lineEnd + 2 : lineEnd + 1;
    return { stripStart: lineStart, stripEnd: afterNewline };
  }

  // Marker is alone on the very last line: drop its leading line break too if present.
  if (lineStart > 0) {
    const beforeNewline =
      source[lineStart - 1] === "\n" && source[lineStart - 2] === "\r"
        ? lineStart - 2
        : lineStart - 1;
    return { stripStart: beforeNewline, stripEnd: lineEnd };
  }

  return { stripStart: lineStart, stripEnd: lineEnd };
}

function collectMarkers(source: string): ReadonlyArray<MarkerMatch> {
  if (!source.includes("<!--")) return [];
  const codeRanges = findCodeRanges(source);
  const markers: MarkerMatch[] = [];
  for (const match of source.matchAll(MARKER_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    if (insideAnyRange(start, codeRanges)) continue;
    const kind: MarkerKind =
      match[1] !== undefined ? "open" : match[2] !== undefined ? "close" : "legacy";
    const { stripStart, stripEnd } = expandStandaloneMarkerSpan(source, start, end);
    markers.push({ kind, start, end, stripStart, stripEnd });
  }
  return markers;
}

function decodeCommonHtmlEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (full, dec, hex, named) => {
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    switch (named) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        return full;
    }
  });
}

function stripInlineMarkdownPreservingCode(markdown: string): string {
  // Replace fenced and inline code spans with placeholders so underscores, asterisks,
  // and tildes inside code identifiers (e.g. `DB_ID`, `~/ops/*.sql`) stay verbatim.
  const codeSpans: string[] = [];
  const placeholder = (content: string) => {
    const index = codeSpans.length;
    codeSpans.push(content);
    return `\uE000${index}\uE001`;
  };

  const withoutCode = markdown
    .replace(/```[^\r\n]*\r?\n?([\s\S]*?)```/g, (_match, body: string) => ` ${placeholder(body)} `)
    .replace(/~~~[^\r\n]*\r?\n?([\s\S]*?)~~~/g, (_match, body: string) => ` ${placeholder(body)} `)
    .replace(/(`+)([^\r\n]*?)\1/g, (_match, _ticks: string, body: string) => placeholder(body));

  const cleaned = decodeCommonHtmlEntities(
    withoutCode
      .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1")
      .replace(IMAGE_MARKDOWN_PATTERN, (_match, alt: string) =>
        alt.trim() ? ` ${alt.trim()} ` : " ",
      )
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
      .replace(/\*\*([^*\r\n]+?)\*\*/g, "$1")
      .replace(/__([^_\r\n]+?)__/g, "$1")
      .replace(/~~([^~\r\n]+?)~~/g, "$1")
      .replace(/(^|[\s([{"'])\*([^*\r\n]+?)\*(?=$|[\s.,!?;:)\]}"'])/g, "$1$2")
      .replace(/(^|[\s([{"'])_([^_\r\n]+?)_(?=$|[\s.,!?;:)\]}"'])/g, "$1$2"),
  );

  return cleaned.replace(/\uE000(\d+)\uE001/g, (_match, rawIndex: string) => {
    return codeSpans[Number(rawIndex)] ?? "";
  });
}

function botHighlightPlainText(markdown: string): string {
  return stripInlineMarkdownPreservingCode(markdown).replace(/\s+/g, " ").trim();
}

function formatBotHighlightSnippet(
  markdown: string,
  maxLength: number = BOT_HIGHLIGHT_SNIPPET_MAX_LENGTH,
): string {
  const plain = botHighlightPlainText(markdown);
  if (plain.length <= maxLength) return plain;
  let end = Math.max(1, maxLength - 1);
  // Avoid splitting a UTF-16 surrogate pair.
  const prev = plain.charCodeAt(end - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) end -= 1;
  return `${plain.slice(0, end).trimEnd()}…`;
}

function trimOuterBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");
}

/**
 * Splits a message into plain and highlighted (`<!-- t3:highlight --> ... <!-- /t3:highlight -->`)
 * segments while cleanly stripping legacy `<!-- t3:item ... -->` markers outside code blocks/spans.
 */
export function parseBotHighlights(text: string): ParsedBotHighlights {
  if (!text.includes("<!--")) {
    return {
      segments: text.length > 0 ? [{ kind: "plain", text }] : [],
      highlights: [],
      hadMarkers: false,
    };
  }
  const markers = collectMarkers(text);
  if (markers.length === 0) {
    return {
      segments: text.length > 0 ? [{ kind: "plain", text }] : [],
      highlights: [],
      hadMarkers: false,
    };
  }

  const segments: BotHighlightSegment[] = [];
  const highlights: BotHighlightBlock[] = [];
  let inHighlight = false;
  let buffer = "";
  let cursor = 0;

  const flushPlain = () => {
    const cleaned = trimOuterBlankLines(buffer);
    buffer = "";
    if (cleaned.trim().length === 0) return;
    const previous = segments.at(-1);
    if (previous?.kind === "plain") {
      segments[segments.length - 1] = { kind: "plain", text: `${previous.text}\n\n${cleaned}` };
    } else {
      segments.push({ kind: "plain", text: cleaned });
    }
  };

  const flushHighlight = () => {
    const cleaned = trimOuterBlankLines(buffer);
    buffer = "";
    if (cleaned.trim().length === 0) return;
    const matchText = botHighlightPlainText(cleaned);
    const snippet =
      formatBotHighlightSnippet(cleaned) ||
      (cleaned.includes("![") ? "Highlighted image" : "Highlighted item");
    const block: BotHighlightBlock = {
      index: highlights.length,
      text: cleaned,
      snippet,
      matchText,
    };
    highlights.push(block);
    segments.push({ kind: "highlight", ...block });
  };

  for (const marker of markers) {
    const sliceEnd = Math.max(cursor, marker.stripStart);
    buffer += text.slice(cursor, sliceEnd);
    cursor = Math.max(cursor, marker.stripEnd);

    if (marker.kind === "legacy") {
      continue;
    }
    if (marker.kind === "open") {
      if (!inHighlight) {
        flushPlain();
        inHighlight = true;
      }
      continue;
    }
    // marker.kind === "close"
    if (inHighlight) {
      flushHighlight();
      inHighlight = false;
    }
  }

  buffer += text.slice(cursor);
  if (inHighlight) {
    flushHighlight();
  } else {
    flushPlain();
  }

  return { segments, highlights, hadMarkers: true };
}

export function extractBotHighlights(text: string): ReadonlyArray<BotHighlightBlock> {
  return parseBotHighlights(text).highlights;
}

/** Strips highlight and legacy triage comment markers outside code blocks/spans. */
export function stripBotMarkers(text: string): string {
  if (!text.includes("<!--")) return text;
  const markers = collectMarkers(text);
  if (markers.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const marker of markers) {
    const sliceEnd = Math.max(cursor, marker.stripStart);
    result += text.slice(cursor, sliceEnd);
    cursor = Math.max(cursor, marker.stripEnd);
  }
  result += text.slice(cursor);
  return result;
}

function normalizeForMatch(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function significantLines(value: string): ReadonlyArray<string> {
  return value
    .split(/\r?\n/)
    .map((line) => normalizeForMatch(botHighlightPlainText(line)))
    .filter((line) => line.length >= 6);
}

function findAllOccurrences(haystack: string, needle: string): ReadonlyArray<number> {
  if (needle.length === 0) return [];
  const positions: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    positions.push(idx);
    from = idx + 1;
  }
  return positions;
}

/**
 * Locates a user's citation inside an assistant message using its surrounding context
 * (`prefix` / `suffix`) and approximate `start` offset, returning the indices of every
 * highlight block that overlaps the located citation span.
 */
export function findCitedBotHighlightIndices(
  messageText: string,
  citation: Pick<AssistantCitation, "text" | "prefix" | "suffix" | "start" | "end">,
): ReadonlySet<number> {
  const parsed = parseBotHighlights(messageText);
  if (parsed.highlights.length === 0) return new Set();

  const quote = normalizeForMatch(botHighlightPlainText(citation.text));
  if (quote.length === 0) return new Set();

  // Build normalized plain text across all segments and record each segment's [start, end) range.
  const ranges: Array<{
    readonly kind: "plain" | "highlight";
    readonly highlightIndex: number | null;
    readonly start: number;
    readonly end: number;
  }> = [];
  let combined = "";
  for (const segment of parsed.segments) {
    const segPlain = normalizeForMatch(botHighlightPlainText(segment.text));
    if (segPlain.length === 0) continue;
    if (combined.length > 0) combined += " ";
    const start = combined.length;
    combined += segPlain;
    const end = combined.length;
    ranges.push({
      kind: segment.kind,
      highlightIndex: segment.kind === "highlight" ? segment.index : null,
      start,
      end,
    });
  }

  const prefix = normalizeForMatch(botHighlightPlainText(citation.prefix));
  const suffix = normalizeForMatch(botHighlightPlainText(citation.suffix));

  const hasContext = prefix.length > 0 || suffix.length > 0;
  const locateSpan = ():
    | { readonly kind: "matched"; readonly start: number; readonly end: number }
    | { readonly kind: "rejected" }
    | { readonly kind: "not-found" } => {
    const candidates = findAllOccurrences(combined, quote);
    if (candidates.length === 0) return { kind: "not-found" };
    if (candidates.length === 1 && !hasContext) {
      const start = candidates[0]!;
      return { kind: "matched", start, end: start + quote.length };
    }

    // Score each candidate by prefix/suffix agreement first, then proximity to citation.start.
    let bestPos = candidates[0]!;
    let bestScore = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const pos of candidates) {
      let score = 0;
      if (prefix.length > 0) {
        const before = combined.slice(Math.max(0, pos - prefix.length - 2), pos).trimEnd();
        if (before.endsWith(prefix)) score += prefix.length * 2;
        else {
          // Compare trailing slice in case a formatting boundary shifted a few characters.
          const tail = prefix.slice(-Math.min(prefix.length, 16));
          if (tail.length >= 4 && before.endsWith(tail)) score += tail.length;
        }
      }
      if (suffix.length > 0) {
        const after = combined
          .slice(pos + quote.length, pos + quote.length + suffix.length + 2)
          .trimStart();
        if (after.startsWith(suffix)) score += suffix.length * 2;
        else {
          const head = suffix.slice(0, Math.min(suffix.length, 16));
          if (head.length >= 4 && after.startsWith(head)) score += head.length;
        }
      }
      const distance = Math.abs(pos - citation.start);
      if (score > bestScore || (score === bestScore && distance < bestDistance)) {
        bestScore = score;
        bestDistance = distance;
        bestPos = pos;
      }
    }
    // Reject when non-empty citation context actively contradicts every candidate occurrence.
    if (hasContext && bestScore === 0) {
      return { kind: "rejected" };
    }
    return { kind: "matched", start: bestPos, end: bestPos + quote.length };
  };

  const span = locateSpan();
  if (span.kind === "rejected") {
    return new Set();
  }
  if (span.kind === "matched") {
    const matched = new Set<number>();
    for (const range of ranges) {
      if (range.highlightIndex === null) continue;
      if (range.start < span.end && span.start < range.end) {
        matched.add(range.highlightIndex);
      }
    }
    return matched;
  }

  // Fallback when rendered DOM whitespace/punctuation differs slightly from plain-text extraction:
  // only match highlight blocks whose normalized lines overlap significant lines of the citation.
  const matched = new Set<number>();
  const citeLines = significantLines(citation.text);
  for (const block of parsed.highlights) {
    const blockPlain = normalizeForMatch(block.matchText);
    if (blockPlain.length === 0) continue;
    if (
      (quote.length >= 6 && blockPlain.includes(quote)) ||
      (blockPlain.length >= 6 && quote.includes(blockPlain)) ||
      citeLines.some((line) => blockPlain.includes(line)) ||
      significantLines(block.text).some((line) => quote.includes(line))
    ) {
      matched.add(block.index);
    }
  }
  return matched;
}

/**
 * Fallback matcher when only a highlight's text/snippet is available without the full message.
 */
export function doesCitationMatchBotHighlight(
  citationText: string,
  highlightMarkdownOrPlainText: string,
): boolean {
  const quote = normalizeForMatch(botHighlightPlainText(citationText));
  const highlight = normalizeForMatch(botHighlightPlainText(highlightMarkdownOrPlainText));
  if (quote.length === 0 || highlight.length === 0) return false;
  if (highlight === quote) return true;
  if (quote.length >= 4 && highlight.includes(quote)) return true;
  if (highlight.length >= 4 && quote.includes(highlight)) return true;

  for (const line of significantLines(citationText)) {
    if (highlight.includes(line)) return true;
  }
  for (const line of significantLines(highlightMarkdownOrPlainText)) {
    if (quote.includes(line)) return true;
  }
  return false;
}

export function openBotHighlights(
  bot: Pick<OrchestrationV2ThreadBotConfig, "highlights"> | undefined,
): ReadonlyArray<OrchestrationV2BotHighlight> {
  const highlights = bot?.highlights;
  if (highlights === undefined || highlights.length === 0) return [];
  return highlights.filter((highlight) => highlight.resolvedAt === undefined);
}

export function latestRunOpenBotHighlights(
  bot: Pick<OrchestrationV2ThreadBotConfig, "highlights"> | undefined,
  runId: RunId | null | undefined,
): ReadonlyArray<OrchestrationV2BotHighlight> {
  if (runId == null) return [];
  return openBotHighlights(bot).filter((highlight) => highlight.runId === runId);
}

export { botHighlightId };
