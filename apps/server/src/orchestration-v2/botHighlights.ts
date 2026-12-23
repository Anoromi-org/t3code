import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_HIGHLIGHT_RESOLVED_HISTORY_LIMIT,
  BOT_HIGHLIGHTS_LIMIT,
  botHighlightId,
  type OrchestrationV2BotHighlight,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import { extractBotHighlights } from "@t3tools/shared/botHighlights";
import * as DateTime from "effect/DateTime";

const epoch = DateTime.toEpochMillis;

/**
 * Bounds highlights while preserving chronological order: keeps newest open highlights up to
 * `BOT_HIGHLIGHTS_LIMIT` and newest resolved highlights up to `BOT_HIGHLIGHT_RESOLVED_HISTORY_LIMIT`
 * so re-extraction on replay never re-opens recently cleared highlights.
 */
function boundBotHighlights(
  highlights: ReadonlyArray<OrchestrationV2BotHighlight>,
): ReadonlyArray<OrchestrationV2BotHighlight> {
  const open = highlights.filter((item) => item.resolvedAt === undefined);
  const resolved = highlights.filter((item) => item.resolvedAt !== undefined);
  if (
    open.length <= BOT_HIGHLIGHTS_LIMIT &&
    resolved.length <= BOT_HIGHLIGHT_RESOLVED_HISTORY_LIMIT
  ) {
    return highlights;
  }
  const keptOpen = new Set(
    open.length <= BOT_HIGHLIGHTS_LIMIT
      ? open
      : open
          .toSorted((left, right) => epoch(right.createdAt) - epoch(left.createdAt))
          .slice(0, BOT_HIGHLIGHTS_LIMIT),
  );
  const keptResolved = new Set(
    resolved.length <= BOT_HIGHLIGHT_RESOLVED_HISTORY_LIMIT
      ? resolved
      : resolved
          .toSorted(
            (left, right) =>
              epoch(right.resolvedAt ?? right.createdAt) - epoch(left.resolvedAt ?? left.createdAt),
          )
          .slice(0, BOT_HIGHLIGHT_RESOLVED_HISTORY_LIMIT),
  );
  return highlights.filter((item) => keptOpen.has(item) || keptResolved.has(item));
}

export function extractBotHighlightsForRun(
  runId: RunId,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): ReadonlyArray<OrchestrationV2BotHighlight> {
  const replies = messages
    .filter(
      (message) =>
        message.role === "assistant" &&
        !message.streaming &&
        message.text.trim() !== "" &&
        (message.runId === null || message.runId === runId),
    )
    .toSorted((left, right) => epoch(left.createdAt) - epoch(right.createdAt));

  const extracted: Array<OrchestrationV2BotHighlight> = [];
  for (const message of replies) {
    const blocks = extractBotHighlights(message.text);
    for (const block of blocks) {
      extracted.push({
        id: botHighlightId(message.id, block.index),
        messageId: message.id,
        runId,
        index: block.index,
        snippet: block.snippet,
        createdAt: message.updatedAt,
      });
    }
  }
  return extracted;
}

export function mergeExtractedBotHighlights(
  existing: ReadonlyArray<OrchestrationV2BotHighlight> | undefined,
  candidates: ReadonlyArray<OrchestrationV2BotHighlight>,
): {
  readonly highlights: ReadonlyArray<OrchestrationV2BotHighlight>;
  readonly addedCount: number;
} {
  const current = existing ?? [];
  if (candidates.length === 0) {
    return { highlights: current, addedCount: 0 };
  }
  const known = new Set(current.map((item) => item.id));
  const added: Array<OrchestrationV2BotHighlight> = [];
  for (const candidate of candidates) {
    if (known.has(candidate.id)) continue;
    known.add(candidate.id);
    added.push(candidate);
  }
  if (added.length === 0) {
    return { highlights: current, addedCount: 0 };
  }
  return {
    highlights: boundBotHighlights([...current, ...added]),
    addedCount: added.length,
  };
}

export function resolveBotHighlightsByIds(
  existing: ReadonlyArray<OrchestrationV2BotHighlight> | undefined,
  target: { readonly ids?: ReadonlySet<string>; readonly all?: boolean },
  now: DateTime.Utc,
): {
  readonly highlights: ReadonlyArray<OrchestrationV2BotHighlight>;
  readonly changed: boolean;
} {
  const current = existing ?? [];
  if (current.length === 0) {
    return { highlights: current, changed: false };
  }
  let changed = false;
  const next = current.map((item) => {
    if (item.resolvedAt !== undefined) return item;
    if (target.all === true || target.ids?.has(item.id) === true) {
      changed = true;
      return { ...item, resolvedAt: now };
    }
    return item;
  });
  if (!changed) {
    return { highlights: current, changed: false };
  }
  return { highlights: boundBotHighlights(next), changed: true };
}

export function pruneRolledBackBotHighlights(
  existing: ReadonlyArray<OrchestrationV2BotHighlight> | undefined,
  rolledBackRunIds: ReadonlySet<RunId>,
): {
  readonly highlights: ReadonlyArray<OrchestrationV2BotHighlight>;
  readonly changed: boolean;
} {
  const current = existing ?? [];
  if (current.length === 0 || rolledBackRunIds.size === 0) {
    return { highlights: current, changed: false };
  }
  const kept = current.filter(
    (item) => item.runId === undefined || !rolledBackRunIds.has(item.runId),
  );
  return { highlights: kept, changed: kept.length !== current.length };
}
