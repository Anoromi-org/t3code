import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_TRIAGE_WAITING_ITEMS_LIMIT,
  botTriageItemId,
  type OrchestrationV2BotTriageItem,
  type OrchestrationV2BotTriageItemDraft,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { orderBotTriageQueue } from "@t3tools/shared/botTriage";
import {
  htmlRenderFromToolItem,
  mcpAppFromToolItem,
  sentMessageFromToolItem,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { hasBotTriageMarkers } from "@t3tools/shared/botTriage";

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
 * Adds a finished wake's sections. Caught-up single-item wakes stay unsuppressed; caught-up
 * multi-item wakes auto-reveal their highest-priority card and queue the rest; queued wakes wait.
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
  readonly suppressRun: boolean;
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
    return {
      state: { triageLastRunId: runId },
      autoReveal: undefined,
      evicted: [],
      suppressRun: false,
    };
  }
  const caughtUp = !items.some((item) => item.status === "waiting");
  if (caughtUp && added.length === 1) {
    return {
      autoReveal: undefined,
      evicted: [],
      suppressRun: false,
      state: {
        triageLastRunId: runId,
        triageItems: settleWithEvicted(items).kept,
        triageOpenedAt: now,
      },
    };
  }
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
    suppressRun: true,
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

export type BotTriageInlineVisualItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "dynamic_tool" }
>;

/**
 * User-facing inline tool outputs that clients render directly in the timeline (HTML renders,
 * `send_to_user` messages, and MCP apps), excluding routine internal reads like `viewedImagePath`.
 */
function isBotTriageInlineVisualItem(
  item: OrchestrationV2TurnItem,
): item is BotTriageInlineVisualItem {
  if (item.type !== "dynamic_tool") return false;
  if (item.status === "completed") {
    if (htmlRenderFromToolItem(item) !== undefined) return true;
    if (sentMessageFromToolItem(item) !== undefined) return true;
  }
  return mcpAppFromToolItem(item) !== undefined;
}

/**
 * Associates each user-facing inline visual from a suppressed wake run with the triage message
 * it belongs to (matching `botTriageDrafts` selection) and whether it appeared before or after
 * that message in the run's ordinal order. Key `""` holds fallback visuals when no assistant
 * message item is present in the run's turn items.
 */
export function partitionBotTriageRunVisuals(
  runTurnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): ReadonlyMap<
  string,
  {
    readonly before: ReadonlyArray<BotTriageInlineVisualItem>;
    readonly after: ReadonlyArray<BotTriageInlineVisualItem>;
  }
> {
  const ordered = runTurnItems.toSorted((left, right) => left.ordinal - right.ordinal);
  const visuals = ordered.filter(isBotTriageInlineVisualItem);
  if (visuals.length === 0) return new Map();

  const assistantItems = ordered.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
      item.type === "assistant_message" && !item.streaming && item.text.trim() !== "",
  );
  const marked = assistantItems.filter((item) => hasBotTriageMarkers(item.text));
  const targetMessages =
    marked.length > 0 ? marked : assistantItems.length > 0 ? [assistantItems.at(-1)!] : [];

  const groups = new Map<
    string,
    {
      readonly before: Array<BotTriageInlineVisualItem>;
      readonly after: Array<BotTriageInlineVisualItem>;
    }
  >();
  const bucketFor = (key: string) => {
    let bucket = groups.get(key);
    if (bucket === undefined) {
      bucket = { before: [], after: [] };
      groups.set(key, bucket);
    }
    return bucket;
  };

  if (targetMessages.length === 0) {
    bucketFor("").before.push(...visuals);
    return groups;
  }

  for (const visual of visuals) {
    const following = targetMessages.find((message) => message.ordinal >= visual.ordinal);
    if (following !== undefined) {
      bucketFor(following.messageId).before.push(visual);
    } else {
      bucketFor(targetMessages.at(-1)!.messageId).after.push(visual);
    }
  }
  return groups;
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
