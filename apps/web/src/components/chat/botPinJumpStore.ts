import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2BotPin } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { create } from "zustand";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { setThreadDetailsItem, THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import type { OrchestrationV2BotTriageItem } from "@t3tools/contracts/orchestrationV2";

export interface BotPinJumpRequest {
  readonly requestId: number;
  readonly threadKey: string;
  readonly pinId: string;
  readonly runId?: RunId;
  readonly messageId?: MessageId;
  readonly createdAtMs: number;
  /** A triage item's section to bring into view instead of flashing the whole message. */
  readonly sectionId?: string;
}

interface BotPinJumpStoreState {
  readonly request: BotPinJumpRequest | null;
  readonly nextRequestId: number;
}

export const useBotPinJumpStore = create<BotPinJumpStoreState>(() => ({
  request: null,
  nextRequestId: 1,
}));

export function requestBotPinJump(threadRef: ScopedThreadRef, pin: OrchestrationV2BotPin): void {
  const threadKey = scopedThreadKey(threadRef);
  useBotPinJumpStore.setState((state) => ({
    nextRequestId: state.nextRequestId + 1,
    request: {
      requestId: state.nextRequestId,
      threadKey,
      pinId: pin.id,
      ...(pin.runId === undefined ? {} : { runId: pin.runId }),
      ...(pin.messageId === undefined ? {} : { messageId: pin.messageId }),
      createdAtMs: DateTime.toEpochMillis(pin.createdAt),
    },
  }));
}

export function requestBotTriageJump(
  threadRef: ScopedThreadRef,
  item: OrchestrationV2BotTriageItem,
): void {
  const threadKey = scopedThreadKey(threadRef);
  useBotPinJumpStore.setState((state) => ({
    nextRequestId: state.nextRequestId + 1,
    request: {
      requestId: state.nextRequestId,
      threadKey,
      pinId: item.id,
      ...(item.runId === undefined ? {} : { runId: item.runId }),
      messageId: item.messageId,
      createdAtMs: DateTime.toEpochMillis(item.createdAt),
      sectionId: item.id,
    },
  }));
}

export function clearBotPinJump(requestId?: number): void {
  useBotPinJumpStore.setState((state) => {
    if (state.request === null) return state;
    if (requestId !== undefined && state.request.requestId !== requestId) return state;
    return { request: null };
  });
}

export function useBotPinJumpRequest(threadKey: string): BotPinJumpRequest | null {
  return useBotPinJumpStore((state) =>
    state.request !== null && state.request.threadKey === threadKey ? state.request : null,
  );
}

/** Opens Thread Details and ensures the bot Pins section is visible. */
export function showBotPinsPanel(
  threadRef: ScopedThreadRef,
  presentation?: "inline" | "popover",
): void {
  const pinsItem = THREAD_DETAILS_ITEMS.find((item) => item.id === "pins");
  if (pinsItem) {
    updateClientSettings({
      threadDetailsItems: setThreadDetailsItem(getClientSettings(), pinsItem, true),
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
