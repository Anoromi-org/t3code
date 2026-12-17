import type { RunId } from "@t3tools/contracts/baseSchemas";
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
 * Keeps the newest waiting items, and shown items only while their wake still has waiting ones
 * (they keep that wake's message in the feed). A dropped item's section simply shows in the feed,
 * so the list empties once the user has caught up.
 */
function settle(
  items: ReadonlyArray<OrchestrationV2BotTriageItem>,
): ReadonlyArray<OrchestrationV2BotTriageItem> {
  const waiting = items.filter((item) => item.status === "waiting");
  const keptWaiting = new Set(
    waiting.toSorted(updatedAtDescending).slice(0, BOT_TRIAGE_WAITING_ITEMS_LIMIT),
  );
  const waitingRunIds = new Set([...keptWaiting].map((item) => item.runId));
  return items.filter((item) =>
    item.status === "waiting"
      ? keptWaiting.has(item)
      : item.runId !== undefined && waitingRunIds.has(item.runId),
  );
}

/**
 * Adds a finished wake's sections. When nothing is waiting, the wake's top item goes straight to
 * the feed and the rest wait; otherwise the whole wake waits behind what is already queued.
 */
export function ingestBotTriageItems(
  current: BotTriageState,
  runId: RunId,
  drafts: ReadonlyArray<OrchestrationV2BotTriageItemDraft>,
  now: DateTime.Utc,
): BotTriageState {
  const items = current.triageItems ?? [];
  const known = new Set(items.map((item) => item.id));
  const added: Array<OrchestrationV2BotTriageItem> = [];
  for (const draft of drafts) {
    const id = botTriageItemId(draft.messageId, draft.sectionIndex);
    if (known.has(id)) continue;
    known.add(id);
    added.push({ ...draft, id, status: "waiting", createdAt: now, updatedAt: now });
  }
  if (added.length === 0) return { triageLastRunId: runId };
  const caughtUp = !items.some((item) => item.status === "waiting");
  const first = caughtUp ? orderBotTriageQueue(added)[0] : undefined;
  return {
    triageLastRunId: runId,
    triageItems: settle([
      ...items,
      ...added.map((item) => (item === first ? { ...item, status: "shown" as const } : item)),
    ]),
    ...(caughtUp
      ? { triageOpenedAt: now }
      : current.triageOpenedAt === undefined
        ? {}
        : { triageOpenedAt: current.triageOpenedAt }),
  };
}

export function openBotTriageItem(
  current: BotTriageState,
  itemId: string,
  now: DateTime.Utc,
): BotTriageState {
  return {
    triageItems: settle(
      (current.triageItems ?? []).map((item) =>
        item.id === itemId ? { ...item, status: "shown", updatedAt: now } : item,
      ),
    ),
    triageOpenedAt: now,
  };
}
