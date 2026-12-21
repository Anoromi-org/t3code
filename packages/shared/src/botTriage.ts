import { MessageId, type RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_TRIAGE_EXCERPT_MAX_LENGTH,
  BOT_TRIAGE_PREVIEW_MAX_LENGTH,
  BOT_TRIAGE_TITLE_MAX_LENGTH,
  type OrchestrationV2Actor,
  type OrchestrationV2BotTriageItem,
  type OrchestrationV2BotTriagePriority,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export interface BotTriageSection {
  readonly sectionIndex: number;
  readonly priority: OrchestrationV2BotTriagePriority;
  readonly title: string;
  readonly excerpt: string;
  /** The section's markdown without its marker, for rendering it on its own. */
  readonly text: string;
}

const MARKER_PATTERN = /<!--\s*t3:item\b([^>]*?)-->/g;
const ATTRIBUTE_PATTERN = /([a-z]+)\s*=\s*"([^"]*)"/g;
const TRAILING_RULE_PATTERN = /\n\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const IMAGE_MARKDOWN_PATTERN = /!\[([^\]]*)\]\([^)]+\)/;

function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    attributes.set(match[1]!, match[2]!);
  }
  return attributes;
}

function readPriority(value: string | undefined): OrchestrationV2BotTriagePriority {
  return value === "high" || value === "low" ? value : "medium";
}

function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function autoTitle(markdown: string): string {
  const lines = markdown.split("\n").map((line) => line.trim());
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const firstLine = heading ?? lines.find((line) => plainText(line).length > 0) ?? "";
  const text = plainText(firstLine);
  if (text.length > 0) {
    const sentence = /^(.+?[.!?])(?:\s|$)/.exec(text)?.[1] ?? text;
    return truncate(sentence, BOT_TRIAGE_TITLE_MAX_LENGTH);
  }
  const imageMatch = IMAGE_MARKDOWN_PATTERN.exec(markdown);
  if (imageMatch !== null) {
    const alt = imageMatch[1]?.trim() ?? "";
    return truncate(alt.length > 0 ? alt : "Image", BOT_TRIAGE_TITLE_MAX_LENGTH);
  }
  return "";
}

function section(
  sectionIndex: number,
  markdown: string,
  priority: OrchestrationV2BotTriagePriority,
  title: string | undefined,
): BotTriageSection | null {
  const text = markdown.replace(TRAILING_RULE_PATTERN, "").trim();
  const excerpt = truncate(plainText(text), BOT_TRIAGE_EXCERPT_MAX_LENGTH);
  const resolvedTitle = truncate(title?.trim() || autoTitle(text), BOT_TRIAGE_TITLE_MAX_LENGTH);
  if (resolvedTitle.length === 0) return null;
  return { sectionIndex, priority, title: resolvedTitle, excerpt, text };
}

/**
 * Splits a bot message at its `<!-- t3:item priority="…" title="…" -->` markers. Text before the
 * first marker stays with the message but is not an item. A message without markers is one
 * medium item, so nothing the bot says drops out of the queue.
 */
export function parseBotTriageSections(text: string): ReadonlyArray<BotTriageSection> {
  const markers = [...text.matchAll(MARKER_PATTERN)];
  if (markers.length === 0) {
    const only = section(0, text, "medium", undefined);
    return only === null ? [] : [only];
  }
  const sections: Array<BotTriageSection> = [];
  for (const [index, marker] of markers.entries()) {
    const start = marker.index + marker[0].length;
    const end = markers[index + 1]?.index ?? text.length;
    const attributes = readAttributes(marker[1] ?? "");
    const parsed = section(
      index,
      text.slice(start, end),
      readPriority(attributes.get("priority")),
      attributes.get("title"),
    );
    if (parsed !== null) sections.push(parsed);
  }
  return sections;
}

export function botTriageCardTurnItemId(itemId: string): TurnItemId {
  return TurnItemId.make(`triage-card:${itemId}`);
}

export function botTriageOutputTurnItemId(sourceItemId: TurnItemId): TurnItemId {
  return TurnItemId.make(`triage-card:output:${sourceItemId}`);
}

export function botTriageCardMessageId(itemId: string): MessageId {
  return MessageId.make(`triage-card:${itemId}`);
}

/** Extracts the source assistant message id from a revealed triage card message id. */
export function botTriageCardSourceMessageId(messageId: string): MessageId | null {
  if (!messageId.startsWith("triage-card:")) return null;
  const rest = messageId.slice("triage-card:".length);
  const hashIndex = rest.lastIndexOf("#");
  if (hashIndex <= 0) return null;
  const sectionIndex = rest.slice(hashIndex + 1);
  if (!/^\d+$/.test(sectionIndex)) return null;
  return MessageId.make(rest.slice(0, hashIndex));
}

/** Bounded markdown preview for bottom hover preview when the raw wake is suppressed or outside the window. */
export function formatBotTriagePreview(markdown: string): string {
  const trimmed = markdown.trim();
  if (trimmed.length <= BOT_TRIAGE_PREVIEW_MAX_LENGTH) return trimmed;
  let end = BOT_TRIAGE_PREVIEW_MAX_LENGTH - 1;
  // Avoid cutting inside a UTF-16 surrogate pair.
  const lastCode = trimmed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return `${trimmed.slice(0, end).trimEnd()}…`;
}

/** Resolves a section's full markdown from its source message, attaching lead text when requested. */
export function resolveBotTriageSectionMarkdown(
  sourceText: string,
  sectionIndex: number,
  includeLead: boolean,
): string | null {
  const split = splitBotTriageMessage(sourceText);
  if (split.sections.length === 0) {
    if (sectionIndex !== 0) return null;
    const only = parseBotTriageSections(sourceText)[0];
    return only ? only.text : null;
  }
  const target = split.sections.find((candidate) => candidate.sectionIndex === sectionIndex);
  if (target === undefined) return null;
  return includeLead && split.lead.length > 0 ? `${split.lead}\n\n${target.text}` : target.text;
}

/** True when the message contains at least one valid `<!-- t3:item ... -->` triage section. */
export function hasBotTriageMarkers(text: string): boolean {
  return splitBotTriageMessage(text).sections.length > 0;
}

/** The message split for rendering: a lead-in without a marker, then one part per section. */
export function splitBotTriageMessage(text: string): {
  readonly lead: string;
  readonly sections: ReadonlyArray<BotTriageSection>;
} {
  const first = text.search(MARKER_PATTERN);
  if (first < 0) return { lead: text, sections: [] };
  return { lead: text.slice(0, first).trim(), sections: parseBotTriageSections(text) };
}

const PRIORITY_RANK: Record<OrchestrationV2BotTriagePriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const epoch = DateTime.toEpochMillis;

/** Waiting items by priority, oldest first; items ingested together keep the bot's order. */
export function orderBotTriageQueue(
  items: ReadonlyArray<OrchestrationV2BotTriageItem>,
): ReadonlyArray<OrchestrationV2BotTriageItem> {
  return items
    .filter((item) => item.status === "waiting")
    .sort(
      (left, right) =>
        PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] ||
        epoch(left.createdAt) - epoch(right.createdAt),
    );
}

const OPEN_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export interface BotTriageFeedFilter {
  readonly hiddenRunIds: ReadonlySet<RunId>;
  readonly waitingItemIds: ReadonlySet<string>;
}

function sameSet<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

// Keyed by bot config so a render that changes nothing (typing, streaming) gets the same sets
// back and memoized timeline rows keep hitting.
const feedFilterCache = new WeakMap<OrchestrationV2ThreadBotConfig, BotTriageFeedFilter>();

/**
 * What the feed leaves out while the bot's triage queue is on: runs whose every item still
 * waits, and wakes still being answered or finished after the newest wake the queue took in,
 * so a wake does not show in the feed before the server sorts it. Null when the queue is off.
 */
export function botTriageFeedFilter(
  bot: OrchestrationV2ThreadBotConfig | undefined,
  projection: {
    readonly runs: ReadonlyArray<
      Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "userMessageId"> &
        Partial<Pick<OrchestrationV2Run, "triageSuppressed">>
    >;
    readonly visibleTurnItems: ReadonlyArray<{
      readonly item: {
        readonly type: string;
        readonly runId?: RunId | null;
        readonly createdBy?: OrchestrationV2Actor;
        readonly messageId?: MessageId;
      };
    }>;
  } | null,
): BotTriageFeedFilter | null {
  if (bot?.triageQueueEnabled !== true) return null;
  const items = bot.triageItems ?? [];
  const waitingItemIds = new Set(
    items.filter((item) => item.status === "waiting").map((item) => item.id),
  );
  const queuedRunIds = new Set(items.flatMap((item) => (item.runId ? [item.runId] : [])));
  const shownRunIds = new Set(
    items.flatMap((item) => (item.status === "shown" && item.runId ? [item.runId] : [])),
  );
  const hiddenRunIds = new Set([...queuedRunIds].filter((runId) => !shownRunIds.has(runId)));
  const userPrompts = new Set<MessageId>();
  const wakePrompts = new Set<MessageId>();
  const humanInputRunIds = new Set<RunId>();
  const notificationRunIds = new Set<RunId>();
  for (const { item } of projection?.visibleTurnItems ?? []) {
    if (item.type === "user_message") {
      if (item.createdBy === "user") {
        if (item.messageId) userPrompts.add(item.messageId);
        if (item.runId != null) humanInputRunIds.add(item.runId);
      } else if (item.messageId) {
        wakePrompts.add(item.messageId);
      }
    } else if (item.type === "notification" && item.runId != null) {
      notificationRunIds.add(item.runId);
    }
  }
  const hasWaitingItems = waitingItemIds.size > 0;
  const runs = projection?.runs ?? [];
  const lastIngestedOrdinal = runs.find((run) => run.id === bot.triageLastRunId)?.ordinal;
  for (const run of runs) {
    if (run.triageSuppressed === true) {
      hiddenRunIds.add(run.id);
      continue;
    }
    const isWakeRun =
      !humanInputRunIds.has(run.id) &&
      (wakePrompts.has(run.userMessageId) ||
        (notificationRunIds.has(run.id) && !userPrompts.has(run.userMessageId)));
    if (queuedRunIds.has(run.id) || !isWakeRun) continue;
    if (
      hasWaitingItems &&
      (OPEN_RUN_STATUSES.has(run.status) ||
        (run.status === "completed" &&
          lastIngestedOrdinal !== undefined &&
          run.ordinal > lastIngestedOrdinal))
    ) {
      hiddenRunIds.add(run.id);
    }
  }
  const previous = feedFilterCache.get(bot);
  if (
    previous &&
    sameSet(previous.hiddenRunIds, hiddenRunIds) &&
    sameSet(previous.waitingItemIds, waitingItemIds)
  ) {
    return previous;
  }
  const next = { hiddenRunIds, waitingItemIds };
  feedFilterCache.set(bot, next);
  return next;
}

type FeedRows = ReadonlyArray<OrchestrationV2ProjectedTurnItem>;

const visibleRowsCache = new WeakMap<
  FeedRows,
  { readonly hiddenRunIds: ReadonlySet<RunId>; readonly rows: FeedRows }
>();

/**
 * The feed rows without the hidden runs' rows. The same rows and hidden runs give back the
 * same array, so the timeline projection's reference checks and thread-switch cache still hit.
 */
export function withoutHiddenRuns(
  rows: FeedRows,
  hiddenRunIds: ReadonlySet<RunId> | null,
): FeedRows {
  if (hiddenRunIds === null || hiddenRunIds.size === 0) return rows;
  const cached = visibleRowsCache.get(rows);
  if (cached && sameSet(cached.hiddenRunIds, hiddenRunIds)) {
    return cached.rows;
  }
  const kept = rows.filter((row) => row.item.runId === null || !hiddenRunIds.has(row.item.runId));
  const visible = kept.length === rows.length ? rows : kept;
  visibleRowsCache.set(rows, { hiddenRunIds, rows: visible });
  return visible;
}
