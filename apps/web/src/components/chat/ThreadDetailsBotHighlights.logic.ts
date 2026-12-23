import type { MessageId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { TimelineEntry } from "../../session-logic";
import { timelineEntryRunId, type MessagesTimelineRow } from "./MessagesTimeline.logic";

/**
 * Orders open highlights bottom-to-top in timeline order (newest message first, and within
 * the same message highest block index first) so stepping UP (`↑` / `[h`) always moves strictly
 * up in the thread and stepping DOWN (`↓` / `]h`) always moves strictly down.
 */
export function orderBotHighlightsNewestFirst(
  highlights: ReadonlyArray<OrchestrationV2BotHighlight>,
): ReadonlyArray<OrchestrationV2BotHighlight> {
  if (highlights.length <= 1) return highlights;
  return highlights
    .map((highlight, originalIndex) => ({ highlight, originalIndex }))
    .toSorted((left, right) => {
      const timeDelta =
        DateTime.toEpochMillis(right.highlight.createdAt) -
        DateTime.toEpochMillis(left.highlight.createdAt);
      if (timeDelta !== 0) return timeDelta;
      if (left.highlight.messageId === right.highlight.messageId) {
        return right.highlight.index - left.highlight.index;
      }
      return right.originalIndex - left.originalIndex;
    })
    .map(({ highlight }) => highlight);
}

export function resolveActiveHighlightIndex(
  ordered: ReadonlyArray<OrchestrationV2BotHighlight>,
  activeHighlightId: string | null,
): number | null {
  if (activeHighlightId === null || ordered.length === 0) return null;
  const index = ordered.findIndex((highlight) => highlight.id === activeHighlightId);
  return index >= 0 ? index : null;
}

export type HighlightStepDecision =
  | { readonly kind: "none" }
  | {
      readonly kind: "highlight";
      readonly highlight: OrchestrationV2BotHighlight;
      readonly index: number;
    }
  | { readonly kind: "bottom" };

export function computeOlderHighlightStep(
  ordered: ReadonlyArray<OrchestrationV2BotHighlight>,
  activeHighlightId: string | null,
): HighlightStepDecision {
  if (ordered.length === 0) return { kind: "none" };
  const currentIndex = resolveActiveHighlightIndex(ordered, activeHighlightId);
  const nextIndex = currentIndex === null ? 0 : (currentIndex + 1) % ordered.length;
  return { kind: "highlight", highlight: ordered[nextIndex]!, index: nextIndex };
}

export function computeNewerHighlightStep(
  ordered: ReadonlyArray<OrchestrationV2BotHighlight>,
  activeHighlightId: string | null,
): HighlightStepDecision {
  if (ordered.length === 0) return { kind: "none" };
  const currentIndex = resolveActiveHighlightIndex(ordered, activeHighlightId);
  if (currentIndex === null || currentIndex === 0) {
    return { kind: "bottom" };
  }
  const nextIndex = currentIndex - 1;
  return { kind: "highlight", highlight: ordered[nextIndex]!, index: nextIndex };
}

export type BotHighlightJumpTargetResolution =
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

function timelineRowRunId(
  row: MessagesTimelineRow,
  entryRunIdById: ReadonlyMap<string, RunId>,
): RunId | null {
  switch (row.kind) {
    case "message":
      return (
        row.message.runId ?? row.projectedItem?.item.runId ?? entryRunIdById.get(row.id) ?? null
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
      return row.message.runId ?? row.projectedItem?.item.runId ?? null;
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
    if (row.kind === "turn-fold" && row.runId === runId) {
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
      timelineEntryRunId(entry) === runId
    ) {
      return entry;
    }
  }
  return undefined;
}

function findClosestRowIndexByCreatedAt(
  rows: ReadonlyArray<MessagesTimelineRow>,
  createdAtMs: number,
): number {
  let bestIndex = -1;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind !== "message" || row.message.role !== "assistant") continue;
    const rowTimeMs = parseTimestampMs(row.createdAt);
    if (rowTimeMs === null) continue;
    const delta = Math.abs(rowTimeMs - createdAtMs);
    if (delta < bestDelta || (delta === bestDelta && rowTimeMs >= createdAtMs)) {
      bestDelta = delta;
      bestIndex = index;
    }
  }
  return bestIndex;
}

/**
 * Resolves a bot highlight anchor to its loaded timeline row, folded entry, or unloaded history.
 */
export function resolveBotHighlightJumpTarget(input: {
  readonly request: {
    readonly messageId: MessageId;
    readonly runId?: RunId;
    readonly createdAtMs: number;
  };
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly canLoadMoreHistory: boolean;
}): BotHighlightJumpTargetResolution {
  const { request, entries, rows, canLoadMoreHistory } = input;
  const entryRunIdById = new Map<string, RunId>();
  for (const entry of entries) {
    const runId = timelineEntryRunId(entry);
    if (runId !== null) entryRunIdById.set(entry.id, runId);
  }

  const rowIndex = rows.findIndex(
    (row) => row.kind === "message" && row.message.id === request.messageId,
  );
  if (rowIndex >= 0) {
    return { status: "found", rowIndex, rowId: rows[rowIndex]!.id };
  }

  const foldedEntry = entries.find(
    (entry) => entry.kind === "message" && entry.message.id === request.messageId,
  );
  if (foldedEntry !== undefined) {
    return { status: "folded", entryId: foldedEntry.id, attemptId: foldedEntry.attempt?.id };
  }

  if (canLoadMoreHistory) return { status: "unloaded" };

  if (request.runId !== undefined) {
    const byRunRowIndex = findVisibleRowIndexForRun(rows, entryRunIdById, request.runId);
    if (byRunRowIndex >= 0) {
      return { status: "found", rowIndex: byRunRowIndex, rowId: rows[byRunRowIndex]!.id };
    }
    const byRunFolded = findFoldedEntryForRun(entries, request.runId);
    if (byRunFolded !== undefined) {
      return { status: "folded", entryId: byRunFolded.id, attemptId: byRunFolded.attempt?.id };
    }
  }

  const fallbackIndex = findClosestRowIndexByCreatedAt(rows, request.createdAtMs);
  return fallbackIndex >= 0
    ? { status: "found", rowIndex: fallbackIndex, rowId: rows[fallbackIndex]!.id }
    : { status: "missing" };
}
