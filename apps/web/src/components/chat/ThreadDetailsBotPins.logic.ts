import type { MessageId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import type { TimelineEntry } from "../../session-logic";
import { msUntilRelativeTimeChange } from "@t3tools/client-runtime/relative-time";
import { timelineEntryRunId, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { botTriageCardSourceMessageId } from "@t3tools/shared/botTriage";

const BOT_PIN_STALE_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export function isBotPinStale(createdAt: DateTime.Utc, nowMs: number = Date.now()): boolean {
  return nowMs - DateTime.toEpochMillis(createdAt) > BOT_PIN_STALE_AGE_MS;
}

export function msUntilBotPinAgeChange(
  createdAt: DateTime.Utc,
  nowMs: number = Date.now(),
): number | null {
  const iso = DateTime.formatIso(createdAt);
  const nextLabelMs = msUntilRelativeTimeChange(iso, nowMs);
  const untilStaleMs = DateTime.toEpochMillis(createdAt) + BOT_PIN_STALE_AGE_MS + 1 - nowMs;
  if (untilStaleMs > 0 && (nextLabelMs === null || untilStaleMs < nextLabelMs)) {
    return untilStaleMs;
  }
  return nextLabelMs;
}

export type BotPinJumpTargetResolution =
  | { readonly status: "found"; readonly rowIndex: number; readonly rowId: string }
  | {
      readonly status: "folded";
      readonly entryId: string;
      readonly attemptId: RunAttemptId | undefined;
    }
  | { readonly status: "unloaded" }
  | { readonly status: "missing" };

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timelineEntryTriageSourceRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") {
    return entry.projectedItem?.item.type === "assistant_message"
      ? (entry.projectedItem.item.triageSourceRunId ?? null)
      : null;
  }
  if (entry.kind === "html-render" || entry.kind === "sent-message" || entry.kind === "mcp-app") {
    return entry.triageSourceRunId ?? null;
  }
  return null;
}

function timelineRowRunId(
  row: MessagesTimelineRow,
  entryRunIdById: ReadonlyMap<string, RunId>,
): RunId | null {
  switch (row.kind) {
    case "message":
      return (
        row.message.runId ??
        row.projectedItem?.item.runId ??
        (row.projectedItem?.item.type === "assistant_message"
          ? row.projectedItem.item.triageSourceRunId
          : undefined) ??
        entryRunIdById.get(row.id) ??
        null
      );
    case "proposed-plan":
      return row.proposedPlan.runId;
    case "turn-fold":
    case "attempt-fold":
      return row.runId;
    case "work-toggle":
      return row.runId ?? null;
    case "work":
    case "work-live":
      return row.groupedEntries.find((entry) => entry.runId != null)?.runId ?? null;
    case "event":
      return row.projectedItem.item.runId;
    case "assistant-meta":
      return (
        row.message.runId ??
        row.projectedItem?.item.runId ??
        (row.projectedItem?.item.type === "assistant_message"
          ? row.projectedItem.item.triageSourceRunId
          : undefined) ??
        null
      );
    case "sent-message":
    case "html-render":
    case "mcp-app":
      return entryRunIdById.get(row.id) ?? null;
    default:
      return null;
  }
}

function findVisibleRowIndexForRun(
  rows: ReadonlyArray<MessagesTimelineRow>,
  entryRunIdById: ReadonlyMap<string, RunId>,
  runId: RunId,
): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (
      row.kind === "message" &&
      row.message.role === "assistant" &&
      timelineRowRunId(row, entryRunIdById) === runId
    ) {
      return index;
    }
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (
      (row.kind === "sent-message" ||
        row.kind === "proposed-plan" ||
        row.kind === "html-render" ||
        row.kind === "mcp-app") &&
      timelineRowRunId(row, entryRunIdById) === runId
    ) {
      return index;
    }
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "turn-fold" && row.runId === runId) {
      return index;
    }
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (
      (row.kind === "work" || row.kind === "work-live" || row.kind === "event") &&
      timelineRowRunId(row, entryRunIdById) === runId
    ) {
      return index;
    }
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (
      row.kind === "message" &&
      row.message.role === "user" &&
      timelineRowRunId(row, entryRunIdById) === runId
    ) {
      return index;
    }
  }
  return -1;
}

function findFoldedEntryForRun(
  entries: ReadonlyArray<TimelineEntry>,
  runId: RunId,
): TimelineEntry | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      (timelineEntryRunId(entry) ?? timelineEntryTriageSourceRunId(entry)) === runId
    ) {
      return entry;
    }
  }
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if ((timelineEntryRunId(entry) ?? timelineEntryTriageSourceRunId(entry)) === runId) {
      return entry;
    }
  }
  return undefined;
}

function findClosestRowIndexByCreatedAt(
  rows: ReadonlyArray<MessagesTimelineRow>,
  createdAtMs: number,
): number {
  const pickClosest = (predicate: (row: MessagesTimelineRow) => boolean): number => {
    let bestIndex = -1;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!;
      if (!predicate(row)) continue;
      const rowTimeMs = parseTimestampMs(row.createdAt);
      if (rowTimeMs === null) continue;
      const delta = Math.abs(rowTimeMs - createdAtMs);
      if (delta < bestDelta || (delta === bestDelta && rowTimeMs >= createdAtMs)) {
        bestDelta = delta;
        bestIndex = index;
      }
    }
    return bestIndex;
  };

  const assistantIndex = pickClosest(
    (row) =>
      (row.kind === "message" && row.message.role === "assistant") ||
      row.kind === "sent-message" ||
      row.kind === "proposed-plan",
  );
  if (assistantIndex >= 0) return assistantIndex;

  const messageIndex = pickClosest((row) => row.kind === "message");
  if (messageIndex >= 0) return messageIndex;

  return pickClosest(
    (row) => row.kind !== "working" && row.kind !== "thinking" && row.kind !== "assistant-meta",
  );
}

const RUN_WINDOW_TOLERANCE_MS = 2_000;
const LEGACY_HISTORY_LOOKBACK_TOLERANCE_MS = 5_000;

function findContainingRunIdFromEntries(
  entries: ReadonlyArray<TimelineEntry>,
  createdAtMs: number,
): RunId | null {
  const spans = new Map<RunId, { startMs: number; endMs: number }>();
  for (const entry of entries) {
    const runId = timelineEntryRunId(entry);
    if (runId === null) continue;
    const entryMs = parseTimestampMs(entry.createdAt);
    if (entryMs === null) continue;
    const current = spans.get(runId);
    if (current === undefined) {
      spans.set(runId, { startMs: entryMs, endMs: entryMs });
    } else {
      if (entryMs < current.startMs) current.startMs = entryMs;
      if (entryMs > current.endMs) current.endMs = entryMs;
    }
  }
  let matchedRunId: RunId | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const [runId, { startMs, endMs }] of spans) {
    if (
      createdAtMs < startMs - RUN_WINDOW_TOLERANCE_MS ||
      createdAtMs > endMs + RUN_WINDOW_TOLERANCE_MS
    ) {
      continue;
    }
    const span = Math.max(0, endMs - startMs);
    if (span <= bestSpan) {
      bestSpan = span;
      matchedRunId = runId;
    }
  }
  return matchedRunId;
}

/**
 * Resolves a bot pin bookmark to a row in the loaded timeline, a folded entry to expand,
 * or an unloaded history point to page toward. Legacy pins without `runId`/`messageId`
 * resolve by their `createdAt` timestamp against loaded entries and messages.
 */
export function resolveBotPinJumpTarget(input: {
  readonly request: {
    readonly runId?: RunId;
    readonly messageId?: MessageId;
    readonly createdAtMs: number;
  };
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly canLoadMoreHistory: boolean;
}): BotPinJumpTargetResolution {
  const { request, entries, rows, canLoadMoreHistory } = input;
  const entryRunIdById = new Map<string, RunId>();
  for (const entry of entries) {
    const runId = timelineEntryRunId(entry) ?? timelineEntryTriageSourceRunId(entry);
    if (runId !== null) {
      entryRunIdById.set(entry.id, runId);
    }
  }

  const resolveByRun = (runId: RunId): BotPinJumpTargetResolution | null => {
    const rowIndex = findVisibleRowIndexForRun(rows, entryRunIdById, runId);
    if (rowIndex >= 0) {
      return { status: "found", rowIndex, rowId: rows[rowIndex]!.id };
    }
    const foldedEntry = findFoldedEntryForRun(entries, runId);
    if (foldedEntry !== undefined) {
      return { status: "folded", entryId: foldedEntry.id, attemptId: foldedEntry.attempt?.id };
    }
    return null;
  };

  if (request.messageId !== undefined) {
    const rowIndex = rows.findIndex(
      (row) =>
        (row.kind === "message" && row.message.id === request.messageId) ||
        ((row.kind === "sent-message" || row.kind === "proposed-plan") &&
          row.id === request.messageId),
    );
    if (rowIndex >= 0) {
      return { status: "found", rowIndex, rowId: rows[rowIndex]!.id };
    }
    const triageCardRowIndex = rows.findIndex(
      (row) =>
        row.kind === "message" &&
        botTriageCardSourceMessageId(row.message.id) === request.messageId,
    );
    if (triageCardRowIndex >= 0) {
      return {
        status: "found",
        rowIndex: triageCardRowIndex,
        rowId: rows[triageCardRowIndex]!.id,
      };
    }
    const foldedEntry =
      entries.find(
        (entry) =>
          (entry.kind === "message" && entry.message.id === request.messageId) ||
          ((entry.kind === "sent-message" || entry.kind === "proposed-plan") &&
            entry.id === request.messageId),
      ) ??
      entries.find(
        (entry) =>
          entry.kind === "message" &&
          botTriageCardSourceMessageId(entry.message.id) === request.messageId,
      );
    if (foldedEntry !== undefined) {
      return { status: "folded", entryId: foldedEntry.id, attemptId: foldedEntry.attempt?.id };
    }
    if (request.runId === undefined) {
      if (canLoadMoreHistory) return { status: "unloaded" };
      const fallbackIndex = findClosestRowIndexByCreatedAt(rows, request.createdAtMs);
      return fallbackIndex >= 0
        ? { status: "found", rowIndex: fallbackIndex, rowId: rows[fallbackIndex]!.id }
        : { status: "missing" };
    }
  }

  if (request.runId !== undefined) {
    const byRun = resolveByRun(request.runId);
    if (byRun !== null) return byRun;
    if (canLoadMoreHistory) return { status: "unloaded" };
    const fallbackIndex = findClosestRowIndexByCreatedAt(rows, request.createdAtMs);
    return fallbackIndex >= 0
      ? { status: "found", rowIndex: fallbackIndex, rowId: rows[fallbackIndex]!.id }
      : { status: "missing" };
  }

  const containingRunId = findContainingRunIdFromEntries(entries, request.createdAtMs);
  if (containingRunId !== null) {
    const byContainingRun = resolveByRun(containingRunId);
    if (byContainingRun !== null) return byContainingRun;
  }

  let earliestLoadedMs: number | null = null;
  for (const row of rows) {
    const rowTimeMs = parseTimestampMs(row.createdAt);
    if (rowTimeMs !== null && (earliestLoadedMs === null || rowTimeMs < earliestLoadedMs)) {
      earliestLoadedMs = rowTimeMs;
    }
  }
  if (
    canLoadMoreHistory &&
    (earliestLoadedMs === null ||
      request.createdAtMs < earliestLoadedMs - LEGACY_HISTORY_LOOKBACK_TOLERANCE_MS)
  ) {
    return { status: "unloaded" };
  }

  const closestIndex = findClosestRowIndexByCreatedAt(rows, request.createdAtMs);
  return closestIndex >= 0
    ? { status: "found", rowIndex: closestIndex, rowId: rows[closestIndex]!.id }
    : { status: "missing" };
}
