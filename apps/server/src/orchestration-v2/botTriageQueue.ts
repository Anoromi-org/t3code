import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_TRIAGE_WAITING_ITEMS_LIMIT,
  botTriageItemId,
  type OrchestrationV2BotTriageItem,
  type OrchestrationV2BotTriageItemDraft,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { orderBotTriageQueue } from "@t3tools/shared/botTriage";
import * as DateTime from "effect/DateTime";

type BotTriageState = Pick<
  OrchestrationV2ThreadBotConfig,
  "triageItems" | "triageOpenedAt" | "triageLastRunId"
>;

const updatedAtDescending = (
  left: OrchestrationV2BotTriageItem,
  right: OrchestrationV2BotTriageItem,
) => DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt);

/**
 * Keeps the newest waiting items, and legacy `shown` items only while their wake still has
 * waiting ones. Returns any waiting items dropped by the cap so the orchestrator can materialize
 * them as revealed cards instead of losing them behind a suppressed wake run.
 */
function settleWithEvicted(items: ReadonlyArray<OrchestrationV2BotTriageItem>): {
  readonly kept: ReadonlyArray<OrchestrationV2BotTriageItem>;
  readonly evicted: ReadonlyArray<OrchestrationV2BotTriageItem>;
} {
  const waiting = items.filter((item) => item.status === "waiting");
  const keptWaiting = new Set(
    waiting.toSorted(updatedAtDescending).slice(0, BOT_TRIAGE_WAITING_ITEMS_LIMIT),
  );
  const evicted = waiting.filter((item) => !keptWaiting.has(item));
  const evictedRunIds = new Set(evicted.flatMap((item) => (item.runId ? [item.runId] : [])));
  const waitingRunIds = new Set([...keptWaiting].map((item) => item.runId));
  const evictedMessageIds = new Set(evicted.map((item) => item.messageId));
  const kept = items
    .filter((item) =>
      item.status === "waiting"
        ? keptWaiting.has(item)
        : item.runId !== undefined &&
          waitingRunIds.has(item.runId) &&
          !evictedRunIds.has(item.runId),
    )
    .map((item) => {
      if (!evictedMessageIds.has(item.messageId) || item.leadPending !== true) return item;
      const { leadPending: _leadPending, ...rest } = item;
      return rest;
    });
  return { kept, evicted };
}

function withoutLeadPending(
  items: ReadonlyArray<OrchestrationV2BotTriageItem>,
  messageId: MessageId,
): ReadonlyArray<OrchestrationV2BotTriageItem> {
  return items.map((item) => {
    if (item.messageId !== messageId || item.leadPending !== true) return item;
    const { leadPending: _leadPending, ...rest } = item;
    return rest;
  });
}

/**
 * Adds a finished wake's sections. When nothing is waiting, the wake's highest-priority item is
 * returned as `autoReveal` to append immediately at the bottom of the thread and the rest wait;
 * otherwise the whole wake waits behind what is already queued. Any older waiting items evicted
 * by the queue cap are returned in `evicted` so they are materialized instead of dropped.
 */
export function ingestBotTriageItems(
  current: BotTriageState,
  runId: RunId,
  drafts: ReadonlyArray<OrchestrationV2BotTriageItemDraft>,
  now: DateTime.Utc,
): {
  readonly state: BotTriageState;
  readonly autoReveal: OrchestrationV2BotTriageItem | undefined;
  readonly evicted: ReadonlyArray<OrchestrationV2BotTriageItem>;
} {
  const items = current.triageItems ?? [];
  const known = new Set(items.map((item) => item.id));
  const added: Array<OrchestrationV2BotTriageItem> = [];
  for (const draft of drafts) {
    const id = botTriageItemId(draft.messageId, draft.sectionIndex);
    if (known.has(id)) continue;
    known.add(id);
    added.push({ ...draft, id, status: "waiting", createdAt: now, updatedAt: now });
  }
  if (added.length === 0) {
    return { state: { triageLastRunId: runId }, autoReveal: undefined, evicted: [] };
  }
  const caughtUp = !items.some((item) => item.status === "waiting");
  const autoReveal = caughtUp ? orderBotTriageQueue(added)[0] : undefined;
  const remainingAdded =
    autoReveal === undefined
      ? added
      : withoutLeadPending(
          added.filter((item) => item !== autoReveal),
          autoReveal.messageId,
        );
  const { kept, evicted } = settleWithEvicted([...items, ...remainingAdded]);
  return {
    autoReveal,
    evicted,
    state: {
      triageLastRunId: runId,
      triageItems: kept,
      ...(caughtUp
        ? { triageOpenedAt: now }
        : current.triageOpenedAt === undefined
          ? {}
          : { triageOpenedAt: current.triageOpenedAt }),
    },
  };
}

export function openBotTriageItem(
  current: BotTriageState,
  itemId: string,
  now: DateTime.Utc,
): BotTriageState {
  const existing = current.triageItems ?? [];
  const target = existing.find((item) => item.id === itemId);
  const remaining = existing.filter(
    (item) =>
      item.id !== itemId &&
      !(item.status === "shown" && target?.runId !== undefined && item.runId === target.runId),
  );
  const cleaned =
    target === undefined ? remaining : withoutLeadPending(remaining, target.messageId);
  return {
    triageItems: settleWithEvicted(cleaned).kept,
    triageOpenedAt: now,
  };
}
