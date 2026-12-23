import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_HIGHLIGHT_SNIPPET_MAX_LENGTH,
  botHighlightId,
  type OrchestrationV2BotHighlight,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { createAssistantTextSelector, splitsSurrogatePair } from "./assistantCitations.ts";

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
const INLINE_HTML_WRAPPER_PATTERN =
  /<\/?(?:kbd|strong|b|em|i|code|del|s|ins|u|sub|sup|mark|span|small|summary|details)\b[^>]*>/gi;
const BR_TAG_PATTERN = /<br\s*\/?>/gi;
const AUTOLINK_PATTERN = /<(?:mailto:)?((?:https?:\/\/|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)[^\s<>]*)>/gi;
const ZERO_WIDTH_PATTERN = /[\u200B-\u200D\uFEFF]/g;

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

const TABLE_SEPARATOR_LINE_PATTERN =
  /^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/;

function stripMarkdownTablePipes(text: string): string {
  if (!text.includes("|")) return text;
  const lines = text.split(/\r?\n/);
  const isTableLine = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i += 1) {
    if (!TABLE_SEPARATOR_LINE_PATTERN.test(lines[i]!)) continue;
    // A GFM table requires a header row containing `|` directly above the separator.
    if (i > 0 && lines[i - 1]!.includes("|")) {
      isTableLine[i - 1] = true;
      isTableLine[i] = true;
      for (let k = i + 1; k < lines.length; k += 1) {
        if (lines[k]!.trim().length === 0 || !lines[k]!.includes("|")) break;
        isTableLine[k] = true;
      }
    }
  }
  if (!isTableLine.some(Boolean)) return text;
  return lines
    .map((line, idx) => {
      if (!isTableLine[idx]) return line;
      if (TABLE_SEPARATOR_LINE_PATTERN.test(line)) return "";
      return line.replace(/\|/g, " ");
    })
    .join("\n");
}

const FILE_LINK_LOCATION_SUFFIX_PATTERN = /(?:^|\/)[^/\s:]+:(\d+)(?::(\d+))?$/;
const URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

function stripBalancedMarkdownLinks(
  text: string,
  definedLinkRefs: ReadonlySet<string>,
  includeFileLinkLocations: boolean = false,
): string {
  if (!text.includes("[")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const isImage = text[i] === "!" && text[i + 1] === "[";
    const openBracket = isImage ? i + 1 : text[i] === "[" ? i : -1;
    if (openBracket < 0) {
      out += text[i]!;
      i += 1;
      continue;
    }

    // Find matching closing `]`, respecting nested brackets and backslash escapes.
    let depth = 1;
    let j = openBracket + 1;
    while (j < text.length && depth > 0) {
      const ch = text[j]!;
      if (ch === "\\" && j + 1 < text.length) {
        j += 2;
        continue;
      }
      if (ch === "[") depth += 1;
      else if (ch === "]") depth -= 1;
      j += 1;
    }
    if (depth !== 0) {
      out += text[i]!;
      i += 1;
      continue;
    }
    const label = text.slice(openBracket + 1, j - 1);

    // Inline link/image: [label](destination) with balanced parentheses.
    if (text[j] === "(") {
      let parenDepth = 1;
      let k = j + 1;
      while (k < text.length && parenDepth > 0) {
        const ch = text[k]!;
        if (ch === "\\" && k + 1 < text.length) {
          k += 2;
          continue;
        }
        if (ch === "(") parenDepth += 1;
        else if (ch === ")") parenDepth -= 1;
        k += 1;
      }
      if (parenDepth === 0) {
        const inner = stripBalancedMarkdownLinks(label, definedLinkRefs, includeFileLinkLocations);
        if (isImage) {
          out += inner.trim() ? ` ${inner.trim()} ` : " ";
        } else {
          out += inner;
          if (includeFileLinkLocations) {
            const destination = text.slice(j + 1, k - 1).trim();
            if (!URL_SCHEME_PATTERN.test(destination)) {
              const locMatch = FILE_LINK_LOCATION_SUFFIX_PATTERN.exec(destination);
              if (locMatch !== null) {
                out += ` ${locMatch[1]}${locMatch[2] === undefined ? "" : ` ${locMatch[2]}`}`;
              }
            }
          }
        }
        i = k;
        continue;
      }
    }

    // Reference-style link/image: [label][ref], only when a matching definition exists.
    if (text[j] === "[") {
      const refEnd = text.indexOf("]", j + 1);
      if (refEnd >= 0 && !text.slice(j + 1, refEnd).includes("\n")) {
        const rawRef = text.slice(j + 1, refEnd);
        const lookupRef = (rawRef.length === 0 ? label : rawRef)
          .trim()
          .replace(/\s+/g, " ")
          .toLowerCase();
        if (definedLinkRefs.has(lookupRef)) {
          const inner = stripBalancedMarkdownLinks(
            label,
            definedLinkRefs,
            includeFileLinkLocations,
          );
          out += isImage ? (inner.trim() ? ` ${inner.trim()} ` : " ") : inner;
          i = refEnd + 1;
          continue;
        }
      }
    }

    out += text[i]!;
    i += 1;
  }
  return out;
}

function stripEmphasisPass(value: string): string {
  return value
    .replace(/\*\*\*((?:(?!\*\*\*)[^\n]|\n(?!\n))+?)\*\*\*/g, "$1")
    .replace(/(^|[^\p{L}\p{N}_])___((?:(?!___)[^\n]|\n(?!\n))+?)___(?=$|[^\p{L}\p{N}_])/gu, "$1$2")
    .replace(/\*\*((?:(?!\*\*)[^\n]|\n(?!\n))+?)\*\*/g, "$1")
    .replace(/(^|[^\p{L}\p{N}_])__((?:(?!__)[^\n]|\n(?!\n))+?)__(?=$|[^\p{L}\p{N}_])/gu, "$1$2")
    .replace(/~~((?:(?!~~)[^\n]|\n(?!\n))+?)~~/g, "$1")
    .replace(/(^|[\s([{"'—–-])\*([^*\r\n]+?)\*(?=$|[\s.,!?;:)\]}"'—–-])/g, "$1$2")
    .replace(/(^|[\s([{"'—–-])_([^_\r\n]+?)_(?=$|[\s.,!?;:)\]}"'—–-])/g, "$1$2");
}

function stripInlineMarkdownPreservingCode(
  markdown: string,
  includeFileLinkLocations: boolean = false,
): string {
  // Replace fenced and inline code spans with placeholders so underscores, asterisks,
  // backslashes, HTML entities, and tildes inside code stay verbatim.
  const codeSpans: string[] = [];
  const placeholder = (content: string) => {
    const index = codeSpans.length;
    codeSpans.push(content);
    return `\uE000${index}\uE001`;
  };

  const withoutCode = markdown
    .replace(/(`{3,}|~{3,})[^\r\n]*\r?\n?([\s\S]*?)\1/g, (_match, _fence: string, body: string) => {
      return ` ${placeholder(body)} `;
    })
    .replace(/(`+)([^\r\n]*?)\1/g, (_match, _ticks: string, body: string) => {
      // CommonMark strips one leading and trailing space when both are present and content is non-blank.
      const trimmed =
        body.length >= 2 && body.startsWith(" ") && body.endsWith(" ") && /[^ ]/.test(body)
          ? body.slice(1, -1)
          : body;
      return placeholder(trimmed);
    });

  const definedLinkRefs = new Set<string>();
  const linkDefinitionPattern = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]+\S[^\r\n]*$/gm;
  for (const match of withoutCode.matchAll(linkDefinitionPattern)) {
    const refLabel = match[1]?.trim().replace(/\s+/g, " ").toLowerCase();
    if (refLabel) definedLinkRefs.add(refLabel);
  }

  const blockCleaned = stripMarkdownTablePipes(
    withoutCode
      .replace(/^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S[^\r\n]*$/gm, "")
      .replace(/^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/gm, ""),
  )
    .replace(/^[ \t]*(?:>[ \t]*)+/gm, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/[ \t]+#+[ \t]*$/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "");

  const inlineStripped = stripBalancedMarkdownLinks(
    blockCleaned,
    definedLinkRefs,
    includeFileLinkLocations,
  )
    .replace(AUTOLINK_PATTERN, "$1")
    .replace(BR_TAG_PATTERN, " ")
    .replace(INLINE_HTML_WRAPPER_PATTERN, "");

  const unescaped = decodeCommonHtmlEntities(
    inlineStripped.replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1"),
  );
  const cleaned = stripEmphasisPass(stripEmphasisPass(unescaped));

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
  return value.replace(ZERO_WIDTH_PATTERN, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeAlnum(value: string): string {
  return value
    .replace(ZERO_WIDTH_PATTERN, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tokenizeAlnum(value: string): ReadonlyArray<string> {
  const matches = value
    .replace(ZERO_WIDTH_PATTERN, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
}

function tokenMatches(queryToken: string, candidateToken: string): boolean {
  if (queryToken === candidateToken) return true;
  // File chips render `:42` as `L42` and `:42:3` as `L42:C3`; allow `l42`/`c3` to match `42`/`3`.
  if (
    queryToken.length >= 2 &&
    (queryToken[0] === "l" || queryToken[0] === "c") &&
    /^\d+$/.test(queryToken.slice(1)) &&
    queryToken.slice(1) === candidateToken
  ) {
    return true;
  }
  return false;
}

interface OrderedTokenMatch {
  readonly count: number;
  readonly matchedQueryIndices: ReadonlySet<number>;
}

/**
 * Finds the longest ordered subsequence of `query` inside a bounded span of `target`,
 * returning both the match count and which `query` indices were matched.
 */
function orderedTokenMatch(
  query: ReadonlyArray<string>,
  target: ReadonlyArray<string>,
): OrderedTokenMatch {
  if (query.length === 0 || target.length === 0) {
    return { count: 0, matchedQueryIndices: new Set() };
  }
  const maxSpan = query.length * 4 + 10;

  // For typical citations, run exact LCS so a single rendered chip decoration never stalls matching
  // of subsequent tokens, while enforcing the span bound to reject scattered coincidences.
  if (query.length <= 80 && target.length <= 240) {
    const m = query.length;
    const n = target.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    for (let i = 1; i <= m; i += 1) {
      const q = query[i - 1]!;
      const rowOffset = i * (n + 1);
      const prevRowOffset = (i - 1) * (n + 1);
      for (let j = 1; j <= n; j += 1) {
        if (tokenMatches(q, target[j - 1]!)) {
          dp[rowOffset + j] = dp[prevRowOffset + j - 1]! + 1;
        } else {
          const up = dp[prevRowOffset + j]!;
          const left = dp[rowOffset + j - 1]!;
          dp[rowOffset + j] = up >= left ? up : left;
        }
      }
    }
    const matchedQ: number[] = [];
    const matchedT: number[] = [];
    let i = m;
    let j = n;
    while (i > 0 && j > 0) {
      if (
        tokenMatches(query[i - 1]!, target[j - 1]!) &&
        dp[i * (n + 1) + j] === dp[(i - 1) * (n + 1) + (j - 1)]! + 1
      ) {
        matchedQ.push(i - 1);
        matchedT.push(j - 1);
        i -= 1;
        j -= 1;
      } else if (dp[(i - 1) * (n + 1) + j]! >= dp[i * (n + 1) + (j - 1)]!) {
        i -= 1;
      } else {
        j -= 1;
      }
    }
    if (matchedT.length > 0) {
      const span = matchedT[0]! - matchedT[matchedT.length - 1]! + 1;
      if (span <= maxSpan) {
        return { count: matchedQ.length, matchedQueryIndices: new Set(matchedQ) };
      }
    }
  }

  let bestIndices: Array<number> = [];
  const maxStartOffset = Math.min(query.length, 3);
  for (let qStart = 0; qStart < maxStartOffset; qStart += 1) {
    const anchor = query[qStart]!;
    let attempts = 0;
    for (let tStart = 0; tStart < target.length && attempts < 12; tStart += 1) {
      if (!tokenMatches(anchor, target[tStart]!)) continue;
      attempts += 1;
      let qi = qStart;
      const currentIndices: number[] = [];
      const tLimit = Math.min(target.length, tStart + maxSpan);
      for (let ti = tStart; ti < tLimit && qi < query.length; ti += 1) {
        if (tokenMatches(query[qi]!, target[ti]!)) {
          currentIndices.push(qi);
          qi += 1;
        }
      }
      if (currentIndices.length > bestIndices.length) {
        bestIndices = currentIndices;
      }
      if (bestIndices.length === query.length) {
        return { count: bestIndices.length, matchedQueryIndices: new Set(bestIndices) };
      }
    }
  }
  return { count: bestIndices.length, matchedQueryIndices: new Set(bestIndices) };
}

function significantLines(value: string, stripMarkdown: boolean): ReadonlyArray<string> {
  return value
    .split(/\r?\n/)
    .map((line) => normalizeForMatch(stripMarkdown ? botHighlightPlainText(line) : line))
    .filter((line) => line.length >= 6);
}

function stripTrailingEllipsis(value: string): string {
  return value.replace(/(?:…|\.{3})\s*$/, "").trimEnd();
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

function scoreContextEdge(edgeText: string, expected: string, side: "prefix" | "suffix"): number {
  if (expected.length === 0) return 0;
  const trimmedEdge = side === "prefix" ? edgeText.trimEnd() : edgeText.trimStart();
  if (side === "prefix" ? trimmedEdge.endsWith(expected) : trimmedEdge.startsWith(expected)) {
    return expected.length * 2;
  }
  const sliceLen = Math.min(expected.length, 16);
  const edgeSlice = side === "prefix" ? expected.slice(-sliceLen) : expected.slice(0, sliceLen);
  if (
    edgeSlice.length >= 3 &&
    (side === "prefix" ? trimmedEdge.endsWith(edgeSlice) : trimmedEdge.startsWith(edgeSlice))
  ) {
    return edgeSlice.length;
  }
  const expectedAlnum = normalizeAlnum(expected);
  const actualAlnum = normalizeAlnum(trimmedEdge);
  if (expectedAlnum.length >= 3 && actualAlnum.length >= 3) {
    const alnumSlice =
      side === "prefix"
        ? expectedAlnum.slice(-Math.min(expectedAlnum.length, 16))
        : expectedAlnum.slice(0, Math.min(expectedAlnum.length, 16));
    if (
      alnumSlice.length >= 3 &&
      (side === "prefix" ? actualAlnum.endsWith(alnumSlice) : actualAlnum.startsWith(alnumSlice))
    ) {
      return alnumSlice.length;
    }
  }
  const expectedTokens = tokenizeAlnum(expected);
  const actualTokens = tokenizeAlnum(trimmedEdge);
  if (expectedTokens.length >= 2 && actualTokens.length >= 2) {
    const windowSize = expectedTokens.length + 8;
    const windowTokens =
      side === "prefix" ? actualTokens.slice(-windowSize) : actualTokens.slice(0, windowSize);
    let qi = 0;
    let firstMatchIdx = -1;
    let lastMatchIdx = -1;
    for (let ti = 0; ti < windowTokens.length && qi < expectedTokens.length; ti += 1) {
      if (tokenMatches(expectedTokens[qi]!, windowTokens[ti]!)) {
        if (firstMatchIdx < 0) firstMatchIdx = ti;
        lastMatchIdx = ti;
        qi += 1;
      }
    }
    const touchesEdge =
      side === "prefix"
        ? lastMatchIdx >= windowTokens.length - 2
        : firstMatchIdx >= 0 && firstMatchIdx <= 8;
    if (qi >= 2 && qi / expectedTokens.length >= 0.7 && touchesEdge) {
      return qi * 2;
    }
  }
  return 0;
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

  // Citations come from rendered DOM text (already plain text, never re-strip markdown on the
  // primary pass so inline code containing `*`, `_`, `\`, or `&amp;` stays verbatim).
  const rawQuote = normalizeForMatch(citation.text);
  const strippedQuote = normalizeForMatch(botHighlightPlainText(citation.text));
  if (rawQuote.length === 0 && strippedQuote.length === 0) return new Set();

  // Build normalized plain text across all segments and record each segment's [start, end) range.
  const ranges: Array<{
    readonly kind: "plain" | "highlight";
    readonly highlightIndex: number | null;
    readonly text: string;
    readonly fallbackText: string;
    readonly start: number;
    readonly end: number;
  }> = [];
  let combined = "";
  for (const segment of parsed.segments) {
    const segPlain = normalizeForMatch(botHighlightPlainText(segment.text));
    if (segPlain.length === 0) continue;
    const segFallback = normalizeForMatch(
      stripInlineMarkdownPreservingCode(segment.text, true).replace(/\s+/g, " ").trim(),
    );
    if (combined.length > 0) combined += " ";
    const start = combined.length;
    combined += segPlain;
    const end = combined.length;
    ranges.push({
      kind: segment.kind,
      highlightIndex: segment.kind === "highlight" ? segment.index : null,
      text: segPlain,
      fallbackText: segFallback,
      start,
      end,
    });
  }

  const prefix = normalizeForMatch(citation.prefix);
  const suffix = normalizeForMatch(citation.suffix);
  const hasContext = prefix.length > 0 || suffix.length > 0;
  const hasSubstantialContext =
    normalizeAlnum(prefix).length >= 3 || normalizeAlnum(suffix).length >= 3;

  const locateSpan = (
    quote: string,
  ):
    | { readonly kind: "matched"; readonly start: number; readonly end: number }
    | { readonly kind: "rejected" }
    | { readonly kind: "not-found" } => {
    if (quote.length === 0) return { kind: "not-found" };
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
    const prefixWindow = Math.max(prefix.length + 64, 96);
    const suffixWindow = Math.max(suffix.length + 64, 96);
    for (const pos of candidates) {
      const before = prefix.length > 0 ? combined.slice(Math.max(0, pos - prefixWindow), pos) : "";
      const after =
        suffix.length > 0
          ? combined.slice(pos + quote.length, pos + quote.length + suffixWindow)
          : "";
      const score =
        scoreContextEdge(before, prefix, "prefix") + scoreContextEdge(after, suffix, "suffix");
      const distance = Math.abs(pos - citation.start);
      if (score > bestScore || (score === bestScore && distance < bestDistance)) {
        bestScore = score;
        bestDistance = distance;
        bestPos = pos;
      }
    }
    if (hasSubstantialContext && bestScore === 0) {
      // Reject ambiguous/short citations whose context contradicts every candidate, while allowing
      // a unique multi-word phrase whose adjacent DOM chrome (e.g. file chip) shifted context.
      const isUniqueDistinctiveQuote =
        candidates.length === 1 &&
        quote.includes(" ") &&
        normalizeAlnum(quote).length >= 12 &&
        !(prefix.length >= 6 && combined.includes(prefix)) &&
        !(suffix.length >= 6 && combined.includes(suffix));
      if (!isUniqueDistinctiveQuote) {
        return { kind: "rejected" };
      }
    }
    return { kind: "matched", start: bestPos, end: bestPos + quote.length };
  };

  // File chips render `:42` as `L42` and `:42:3` as `L42:C3`; allow bare `L42`/`C3` selections to match.
  const chipLineOrColumnNumber =
    /^[lc]\d+$/.test(rawQuote) && hasSubstantialContext ? rawQuote.slice(1) : "";
  const quoteCandidates = [
    ...new Set(
      [
        rawQuote,
        stripTrailingEllipsis(rawQuote),
        strippedQuote,
        stripTrailingEllipsis(strippedQuote),
        chipLineOrColumnNumber,
      ].filter((candidate) => candidate.length > 0),
    ),
  ];

  let hadRejectedCandidate = false;
  for (const candidateQuote of quoteCandidates) {
    const span = locateSpan(candidateQuote);
    if (span.kind === "rejected") {
      hadRejectedCandidate = true;
      continue;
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
  }
  if (hadRejectedCandidate) {
    return new Set();
  }

  // Image-only highlights have empty matchText and cite their fallback snippet ("Highlighted image").
  const matched = new Set<number>();
  for (const block of parsed.highlights) {
    if (block.matchText.length === 0) {
      const snippetNorm = normalizeForMatch(block.snippet);
      if (snippetNorm.length > 0 && (rawQuote === snippetNorm || strippedQuote === snippetNorm)) {
        matched.add(block.index);
      }
    }
  }
  if (matched.size > 0) return matched;

  // Ordered alphanumeric token fallback across all segments (plain + highlight) so file-chip path
  // shortening still resolves the exact highlight without clearing unrelated or plain-prose blocks.
  const trimmedQuote = stripTrailingEllipsis(rawQuote) || rawQuote;
  const queryTokens = tokenizeAlnum(trimmedQuote);
  if (queryTokens.length >= 2) {
    const segmentScores = ranges
      .map((range) => {
        const segTokens = tokenizeAlnum(range.fallbackText);
        if (segTokens.length === 0) return null;
        const tokenMatch = orderedTokenMatch(queryTokens, segTokens);
        return {
          range,
          segTokens,
          matchedCount: tokenMatch.count,
          matchedQueryIndices: tokenMatch.matchedQueryIndices,
          queryCoverage: tokenMatch.count / queryTokens.length,
          blockCoverage: tokenMatch.count / segTokens.length,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    let bestMatchedCount = 0;
    let bestQueryCoverage = 0;
    for (const entry of segmentScores) {
      if (entry.matchedCount > bestMatchedCount) {
        bestMatchedCount = entry.matchedCount;
        bestQueryCoverage = entry.queryCoverage;
      }
    }

    const isStrongBlockCover = (entry: (typeof segmentScores)[number]) =>
      (entry.matchedCount >= 3 && entry.blockCoverage >= 0.75) ||
      (entry.segTokens.length === 2 && entry.matchedCount === 2);

    const hasStrongSingleSegmentMatch =
      (queryTokens.length >= 3 && bestMatchedCount >= 3 && bestQueryCoverage >= 0.7) ||
      (queryTokens.length === 2 && bestMatchedCount === 2);

    // Anchor on the strictly strongest matching segment — either a strong single-segment match or
    // the largest strongly covered block in a multi-segment spanning selection — then walk strictly
    // outward in citation order so non-adjacent highlights can never reuse matched tokens.
    const anchorPool = hasStrongSingleSegmentMatch
      ? segmentScores.filter((entry) => entry.matchedCount === bestMatchedCount)
      : (() => {
          const covered = segmentScores.filter(isStrongBlockCover);
          if (covered.length === 0) return [];
          const maxCoveredCount = covered.reduce(
            (max, entry) => Math.max(max, entry.matchedCount),
            0,
          );
          return covered.filter((entry) => entry.matchedCount === maxCoveredCount);
        })();

    if (anchorPool.length > 0) {
      const prefixWindow = Math.max(prefix.length + 64, 96);
      const suffixWindow = Math.max(suffix.length + 64, 96);
      let winner = anchorPool[0]!;
      let winnerContextScore = -1;
      let winnerDistance = Number.POSITIVE_INFINITY;
      for (const candidate of anchorPool) {
        const { range } = candidate;
        const before =
          prefix.length > 0
            ? combined.slice(Math.max(0, range.start - prefixWindow), range.start)
            : "";
        const after = suffix.length > 0 ? combined.slice(range.end, range.end + suffixWindow) : "";
        const contextScore =
          scoreContextEdge(before, prefix, "prefix") + scoreContextEdge(after, suffix, "suffix");
        const distance =
          citation.start < range.start
            ? range.start - citation.start
            : citation.start > range.end
              ? citation.start - range.end
              : 0;
        const prefersCandidate =
          contextScore > winnerContextScore ||
          (contextScore === winnerContextScore && distance < winnerDistance) ||
          (contextScore === winnerContextScore &&
            distance === winnerDistance &&
            range.highlightIndex === null &&
            winner.range.highlightIndex !== null);
        if (prefersCandidate) {
          winner = candidate;
          winnerContextScore = contextScore;
          winnerDistance = distance;
        }
      }
      if (winner.range.highlightIndex !== null) {
        matched.add(winner.range.highlightIndex);
      }

      let minWinnerIdx = queryTokens.length;
      let maxWinnerIdx = -1;
      for (const idx of winner.matchedQueryIndices) {
        if (idx < minWinnerIdx) minWinnerIdx = idx;
        if (idx > maxWinnerIdx) maxWinnerIdx = idx;
      }
      const winnerSegmentIndex = segmentScores.indexOf(winner);
      const consumeAdjacentSegments = (initialTokens: ReadonlyArray<string>, step: -1 | 1) => {
        let remaining = initialTokens;
        for (
          let segIdx = winnerSegmentIndex + step;
          segIdx >= 0 && segIdx < segmentScores.length && remaining.length >= 2;
          segIdx += step
        ) {
          const entry = segmentScores[segIdx]!;
          const remMatch = orderedTokenMatch(remaining, entry.segTokens);
          if (remMatch.count < 2) break;
          const remBlockCoverage = remMatch.count / entry.segTokens.length;
          const coversSmallBlock = entry.segTokens.length === 2 && remMatch.count === 2;
          const stronglyCoversSegment =
            (remMatch.count >= 3 && remBlockCoverage >= 0.75) || coversSmallBlock;
          if (entry.range.highlightIndex !== null) {
            if (!stronglyCoversSegment) break;
            matched.add(entry.range.highlightIndex);
          }
          let minIdx = remaining.length;
          let maxIdx = -1;
          for (const idx of remMatch.matchedQueryIndices) {
            if (idx < minIdx) minIdx = idx;
            if (idx > maxIdx) maxIdx = idx;
          }
          remaining = step === 1 ? remaining.slice(maxIdx + 1) : remaining.slice(0, minIdx);
        }
      };
      if (minWinnerIdx >= 2) {
        consumeAdjacentSegments(queryTokens.slice(0, minWinnerIdx), -1);
      }
      if (queryTokens.length - (maxWinnerIdx + 1) >= 2) {
        consumeAdjacentSegments(queryTokens.slice(maxWinnerIdx + 1), 1);
      }
      return new Set([...matched].sort((a, b) => a - b));
    }
  }

  // Last-resort line/substring fallback when query has < 2 alphanumeric tokens or non-alnum text.
  const plainSegments = ranges
    .filter((range) => range.highlightIndex === null)
    .map((range) => range.text);
  const citeLines = significantLines(citation.text, false).filter(
    (line) => !plainSegments.some((plain) => plain.includes(line)),
  );
  for (const block of parsed.highlights) {
    const blockPlain = normalizeForMatch(block.matchText);
    if (blockPlain.length === 0) continue;
    if (
      (trimmedQuote.length >= 6 &&
        blockPlain.includes(trimmedQuote) &&
        !plainSegments.some((plain) => plain.includes(trimmedQuote))) ||
      (blockPlain.length >= 6 && trimmedQuote.includes(blockPlain)) ||
      citeLines.some((line) => blockPlain.includes(line)) ||
      significantLines(block.text, true).some(
        (line) =>
          trimmedQuote.includes(line) && !plainSegments.some((plain) => plain.includes(line)),
      )
    ) {
      matched.add(block.index);
    }
  }

  return matched;
}

/**
 * Builds an `AssistantCitation` for a specific bot highlight block directly from the source
 * assistant message markdown (used when the highlight is virtualized off-screen).
 */
export function buildBotHighlightCitationFromMarkdown(input: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly messageText: string;
  readonly highlightIndex: number;
}): AssistantCitation | null {
  const parsed = parseBotHighlights(input.messageText);
  let combined = "";
  let targetStart: number | null = null;
  let targetEnd: number | null = null;
  let targetBlock: BotHighlightBlock | null = null;

  for (const segment of parsed.segments) {
    const segPlain = botHighlightPlainText(segment.text);
    if (segment.kind === "highlight" && segment.index === input.highlightIndex) {
      targetBlock = segment;
    }
    if (segPlain.length === 0) continue;
    if (combined.length > 0) combined += "\n";
    const start = combined.length;
    combined += segPlain;
    const end = combined.length;
    if (segment.kind === "highlight" && segment.index === input.highlightIndex) {
      targetStart = start;
      targetEnd = end;
    }
  }

  if (targetStart !== null && targetEnd !== null && targetEnd > targetStart) {
    let clampedEnd = Math.min(targetEnd, targetStart + ASSISTANT_CITATION_MAX_TEXT_LENGTH);
    if (splitsSurrogatePair(combined, clampedEnd)) clampedEnd -= 1;
    const selector = createAssistantTextSelector(combined, targetStart, clampedEnd);
    if (selector !== null) {
      return {
        version: 1,
        ...input.threadRef,
        messageId: input.messageId,
        ...selector,
      };
    }
  }

  if (targetBlock !== null) {
    return buildBotHighlightCitationFromSnippet({
      threadRef: input.threadRef,
      messageId: input.messageId,
      snippet: targetBlock.snippet,
    });
  }
  return null;
}

/**
 * Builds a fallback `AssistantCitation` from a persisted highlight snippet when its source
 * message is in an unloaded history page.
 */
export function buildBotHighlightCitationFromSnippet(input: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly snippet: string;
}): AssistantCitation | null {
  const cleaned = stripTrailingEllipsis(input.snippet).trim() || input.snippet.trim();
  if (cleaned.length === 0) return null;
  let end = Math.min(cleaned.length, ASSISTANT_CITATION_MAX_TEXT_LENGTH);
  if (splitsSurrogatePair(cleaned, end)) end -= 1;
  const selector = createAssistantTextSelector(cleaned, 0, end);
  if (selector === null) return null;
  return {
    version: 1,
    ...input.threadRef,
    messageId: input.messageId,
    ...selector,
  };
}

/**
 * Fallback matcher when only a highlight's text/snippet is available without the full message.
 */
export function doesCitationMatchBotHighlight(
  citationText: string,
  highlightMarkdownOrPlainText: string,
): boolean {
  const rawQuote = normalizeForMatch(citationText);
  const quote = stripTrailingEllipsis(rawQuote) || rawQuote;
  const highlightRaw = normalizeForMatch(botHighlightPlainText(highlightMarkdownOrPlainText));
  const highlight = stripTrailingEllipsis(highlightRaw) || highlightRaw;
  if (quote.length === 0 || highlight.length === 0) return false;
  if (highlight === quote) return true;
  if (quote.length >= 4 && highlight.includes(quote)) return true;
  if (highlight.length >= 4 && quote.includes(highlight)) return true;

  for (const line of significantLines(citationText, false)) {
    if (highlight.includes(line)) return true;
  }
  for (const line of significantLines(highlightMarkdownOrPlainText, true)) {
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
