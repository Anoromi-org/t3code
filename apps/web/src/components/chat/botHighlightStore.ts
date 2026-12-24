import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2BotHighlight,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { openBotHighlights } from "@t3tools/shared/botHighlights";
import * as DateTime from "effect/DateTime";
import { create } from "zustand";

import { computeOlderHighlightStep, orderBotHighlightsNewestFirst } from "./BotHighlightsBar.logic";

export type BotHighlightJumpRequest =
  | {
      readonly requestId: number;
      readonly threadKey: string;
      readonly action: "highlight";
      readonly highlightId: string;
      readonly messageId: MessageId;
      readonly runId?: RunId;
      readonly createdAtMs: number;
    }
  | {
      readonly requestId: number;
      readonly threadKey: string;
      readonly action: "bottom";
    };

interface BotHighlightStoreState {
  readonly activeIdByThread: Readonly<Record<string, string | null>>;
  readonly navigationSeqByThread: Readonly<Record<string, number>>;
  readonly jumpRequest: BotHighlightJumpRequest | null;
  readonly nextRequestId: number;
}

const useBotHighlightStore = create<BotHighlightStoreState>(() => ({
  activeIdByThread: {},
  navigationSeqByThread: {},
  jumpRequest: null,
  nextRequestId: 1,
}));

export function getActiveBotHighlightId(threadKey: string): string | null {
  return useBotHighlightStore.getState().activeIdByThread[threadKey] ?? null;
}

export function getBotHighlightNavigationSeq(threadKey: string): number {
  return useBotHighlightStore.getState().navigationSeqByThread[threadKey] ?? 0;
}

export function setActiveBotHighlightId(threadKey: string, highlightId: string | null): void {
  useBotHighlightStore.setState((state) => {
    const nextSeq = (state.navigationSeqByThread[threadKey] ?? 0) + 1;
    const navigationSeqByThread = { ...state.navigationSeqByThread, [threadKey]: nextSeq };
    if ((state.activeIdByThread[threadKey] ?? null) === highlightId) {
      return { navigationSeqByThread };
    }
    if (highlightId === null) {
      const { [threadKey]: _removed, ...rest } = state.activeIdByThread;
      return { activeIdByThread: rest, navigationSeqByThread };
    }
    return {
      activeIdByThread: {
        ...state.activeIdByThread,
        [threadKey]: highlightId,
      },
      navigationSeqByThread,
    };
  });
}

export function useActiveBotHighlightId(threadKey: string): string | null {
  return useBotHighlightStore((state) => state.activeIdByThread[threadKey] ?? null);
}

export function requestBotHighlightJump(
  threadRef: ScopedThreadRef,
  highlight: OrchestrationV2BotHighlight,
): void {
  const threadKey = scopedThreadKey(threadRef);
  useBotHighlightStore.setState((state) => ({
    nextRequestId: state.nextRequestId + 1,
    activeIdByThread: {
      ...state.activeIdByThread,
      [threadKey]: highlight.id,
    },
    navigationSeqByThread: {
      ...state.navigationSeqByThread,
      [threadKey]: (state.navigationSeqByThread[threadKey] ?? 0) + 1,
    },
    jumpRequest: {
      requestId: state.nextRequestId,
      threadKey,
      action: "highlight",
      highlightId: highlight.id,
      messageId: highlight.messageId,
      ...(highlight.runId === undefined ? {} : { runId: highlight.runId }),
      createdAtMs: DateTime.toEpochMillis(highlight.createdAt),
    },
  }));
}

export function requestBotHighlightBottomJump(threadRef: ScopedThreadRef): void {
  const threadKey = scopedThreadKey(threadRef);
  useBotHighlightStore.setState((state) => {
    const { [threadKey]: _removed, ...rest } = state.activeIdByThread;
    return {
      nextRequestId: state.nextRequestId + 1,
      activeIdByThread: rest,
      navigationSeqByThread: {
        ...state.navigationSeqByThread,
        [threadKey]: (state.navigationSeqByThread[threadKey] ?? 0) + 1,
      },
      jumpRequest: {
        requestId: state.nextRequestId,
        threadKey,
        action: "bottom",
      },
    };
  });
}

export function clearBotHighlightJump(requestId?: number): void {
  useBotHighlightStore.setState((state) => {
    if (state.jumpRequest === null) return state;
    if (requestId !== undefined && state.jumpRequest.requestId !== requestId) return state;
    return { jumpRequest: null };
  });
}

export function isBotHighlightJumpCurrent(requestId: number): boolean {
  return useBotHighlightStore.getState().jumpRequest?.requestId === requestId;
}

export function useBotHighlightJumpRequest(threadKey: string): BotHighlightJumpRequest | null {
  return useBotHighlightStore((state) =>
    state.jumpRequest !== null && state.jumpRequest.threadKey === threadKey
      ? state.jumpRequest
      : null,
  );
}

/** Steps to the next open bot highlight in the timeline (newest first, wrapping when stepped). */
export function stepNextBotHighlight(
  threadRef: ScopedThreadRef,
  bot: Pick<OrchestrationV2ThreadBotConfig, "highlights"> | undefined,
): boolean {
  const ordered = orderBotHighlightsNewestFirst(openBotHighlights(bot));
  const decision = computeOlderHighlightStep(
    ordered,
    getActiveBotHighlightId(scopedThreadKey(threadRef)),
  );
  if (decision.kind !== "highlight") return false;
  requestBotHighlightJump(threadRef, decision.highlight);
  return true;
}
