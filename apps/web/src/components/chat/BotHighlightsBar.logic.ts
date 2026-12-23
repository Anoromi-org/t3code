import { MessageId, type RunAttemptId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { captureAssistantTextRange } from "~/lib/assistantTextSelection";
import type { TimelineEntry } from "../../session-logic";
import { timelineEntryRunId, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  ASSISTANT_CITATION_CONTEXT_LENGTH,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";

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

/**
 * Picks the next open highlight to auto-advance to after dismissing `dismissedId` from `ordered`,
 * or `null` when zero open highlights remain. When `liveOrdered` is supplied after an async resolve,
 * it skips any highlights concurrently dismissed while preserving relative stepping order.
 */
export function computeNextHighlightAfterDismiss(
  ordered: ReadonlyArray<OrchestrationV2BotHighlight>,
  dismissedId: string,
  liveOrdered?: ReadonlyArray<OrchestrationV2BotHighlight>,
): OrchestrationV2BotHighlight | null {
  if (liveOrdered === undefined) {
    const index = ordered.findIndex((highlight) => highlight.id === dismissedId);
    const remaining = ordered.filter((highlight) => highlight.id !== dismissedId);
    if (remaining.length === 0) return null;
    const targetIndex = index < 0 ? 0 : Math.min(index, remaining.length - 1);
    return remaining[targetIndex] ?? null;
  }
  const remaining = liveOrdered.filter((highlight) => highlight.id !== dismissedId);
  if (remaining.length === 0) return null;
  const remainingById = new Map(remaining.map((highlight) => [highlight.id, highlight]));
  const index = ordered.findIndex((highlight) => highlight.id === dismissedId);
  if (index >= 0) {
    for (let nextIdx = index + 1; nextIdx < ordered.length; nextIdx += 1) {
      const candidate = remainingById.get(ordered[nextIdx]!.id);
      if (candidate !== undefined) return candidate;
    }
    for (let prevIdx = index - 1; prevIdx >= 0; prevIdx -= 1) {
      const candidate = remainingById.get(ordered[prevIdx]!.id);
      if (candidate !== undefined) return candidate;
    }
  }
  return remaining[0] ?? null;
}

/**
 * Captures a real `AssistantCitation` covering a mounted `.bot-highlight-block` element's
 * selectable text inside the timeline viewport, clamping to the citation length limit.
 */
export function captureBotHighlightCitationFromDom(input: {
  readonly viewport: HTMLElement;
  readonly highlightElement: HTMLElement;
  readonly threadRef: ScopedThreadRef;
}): AssistantCitation | null {
  const { viewport, highlightElement, threadRef } = input;
  const doc = highlightElement.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(highlightElement);
  const captured = captureAssistantTextRange(viewport, range);
  const messageId = captured?.source.dataset.assistantCitationSource;
  if (!captured || !messageId) return null;

  let text = captured.selector.text;
  let end = captured.selector.end;
  let suffix = captured.selector.suffix;
  if (text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
    let clamped = ASSISTANT_CITATION_MAX_TEXT_LENGTH;
    if (splitsSurrogatePair(text, clamped)) clamped -= 1;
    const remainder = text.slice(clamped);
    text = text.slice(0, clamped);
    const normalizedText = text.replace(/\s+/g, " ");
    end = captured.selector.start + Math.max(1, normalizedText.length);
    const normalizedAfter = `${remainder}${suffix}`.replace(/\s+/g, " ");
    const suffixStart = normalizedText.endsWith(" ") && normalizedAfter.startsWith(" ") ? 1 : 0;
    let suffixEnd = Math.min(
      normalizedAfter.length,
      suffixStart + ASSISTANT_CITATION_CONTEXT_LENGTH,
    );
    if (splitsSurrogatePair(normalizedAfter, suffixEnd)) suffixEnd -= 1;
    suffix = normalizedAfter.slice(suffixStart, suffixEnd);
  }
  if (text.trim().length === 0) return null;

  return {
    version: 1,
    ...threadRef,
    messageId: MessageId.make(messageId),
    text,
    start: captured.selector.start,
    end,
    prefix: captured.selector.prefix,
    suffix,
  };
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
