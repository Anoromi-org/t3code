import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { create } from "zustand";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { setThreadDetailsItem, THREAD_DETAILS_ITEMS } from "./threadDetailsItems";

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
  readonly jumpRequest: BotHighlightJumpRequest | null;
  readonly nextRequestId: number;
}

const useBotHighlightStore = create<BotHighlightStoreState>(() => ({
  activeIdByThread: {},
  jumpRequest: null,
  nextRequestId: 1,
}));

export function getActiveBotHighlightId(threadKey: string): string | null {
  return useBotHighlightStore.getState().activeIdByThread[threadKey] ?? null;
}

export function setActiveBotHighlightId(threadKey: string, highlightId: string | null): void {
  useBotHighlightStore.setState((state) => {
    if ((state.activeIdByThread[threadKey] ?? null) === highlightId) return state;
    if (highlightId === null) {
      const { [threadKey]: _removed, ...rest } = state.activeIdByThread;
      return { activeIdByThread: rest };
    }
    return {
      activeIdByThread: {
        ...state.activeIdByThread,
        [threadKey]: highlightId,
      },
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

export function useBotHighlightJumpRequest(threadKey: string): BotHighlightJumpRequest | null {
  return useBotHighlightStore((state) =>
    state.jumpRequest !== null && state.jumpRequest.threadKey === threadKey
      ? state.jumpRequest
      : null,
  );
}

/** Opens Thread Details and ensures the bot Highlights row is visible. */
export function showBotHighlightsPanel(
  threadRef: ScopedThreadRef,
  presentation?: "inline" | "popover",
): void {
  const highlightsItem = THREAD_DETAILS_ITEMS.find((item) => item.id === "pins");
  if (highlightsItem) {
    updateClientSettings({
      threadDetailsItems: setThreadDetailsItem(getClientSettings(), highlightsItem, true),
    });
  }
  const rightPanel = useRightPanelStore.getState();
  if (presentation !== undefined) {
    rightPanel.setThreadPanelOpen(threadRef, presentation, true);
  } else {
    rightPanel.setThreadPanelOpen(threadRef, "inline", true);
    rightPanel.setThreadPanelOpen(threadRef, "popover", true);
  }
}
