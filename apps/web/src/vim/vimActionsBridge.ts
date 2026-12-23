import type { LegendListRef } from "@legendapp/list/react";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";

export interface ChatVimBridge {
  readonly focusComposer: () => void;
  readonly openDetails: () => void;
  readonly openThreadFind: () => boolean;
  readonly isThreadFindOpen: () => boolean;
  readonly closeThreadFind: () => void;
  readonly citeAssistantText?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  readonly replyToMessage?: (messageId: string) => boolean;
}

export interface TimelineVimBridge {
  readonly getViewport: () => HTMLElement | null;
  readonly getThreadRef: () => ScopedThreadRef | null;
  readonly getThreadKey?: () => string | null;
  readonly getListRef: () => LegendListRef | null;
  readonly getRows: () => ReadonlyArray<MessagesTimelineRow>;
  readonly getBottomInset?: () => number;
  readonly notifyNavigate?: () => void;
  readonly collapseAllFolds: () => void;
  readonly expandAllFolds: () => void;
}

export interface ThreadFindVimBridge {
  readonly nextMatch: () => void;
  readonly previousMatch: () => void;
  readonly hasMatches: () => boolean;
  readonly isOpen: () => boolean;
  readonly close: () => void;
}

export interface SidebarVimBridge {
  readonly ensureOpen: () => void;
}

export interface BotHighlightsVimBridge {
  readonly hasHighlights: () => boolean;
  readonly stepOlder: () => boolean;
  readonly stepNewer: () => boolean;
  readonly dismissHighlight: (highlightId: string) => void;
}

export type VimHighlightLandedTarget =
  | {
      readonly kind: "highlight";
      readonly rowId: string;
      readonly highlightId: string;
    }
  | {
      readonly kind: "bottom";
    };

interface WindowVimBridges {
  chat: ChatVimBridge | null;
  timeline: TimelineVimBridge | null;
  threadFind: ThreadFindVimBridge | null;
  sidebar: SidebarVimBridge | null;
  botHighlights: BotHighlightsVimBridge | null;
  readonly timelineListeners: Set<() => void>;
  readonly highlightLandedListeners: Set<(target: VimHighlightLandedTarget) => void>;
}

const FALLBACK_WINDOW_KEY = {} as Window;
const bridgesByWindow = new WeakMap<Window, WindowVimBridges>();

function windowBridges(view?: Window): WindowVimBridges {
  const key = view ?? (typeof window !== "undefined" ? window : FALLBACK_WINDOW_KEY);
  const existing = bridgesByWindow.get(key);
  if (existing !== undefined) return existing;
  const created: WindowVimBridges = {
    chat: null,
    timeline: null,
    threadFind: null,
    sidebar: null,
    botHighlights: null,
    timelineListeners: new Set(),
    highlightLandedListeners: new Set(),
  };
  bridgesByWindow.set(key, created);
  return created;
}

function notifyTimelineBridgeChange(bridges: WindowVimBridges): void {
  for (const listener of bridges.timelineListeners) listener();
}

export function subscribeTimelineBridgeChange(listener: () => void, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.timelineListeners.add(listener);
  return () => {
    bridges.timelineListeners.delete(listener);
  };
}

export function notifyVimHighlightLanded(rowId: string, highlightId: string, view?: Window): void {
  const target: VimHighlightLandedTarget = { kind: "highlight", rowId, highlightId };
  for (const listener of windowBridges(view).highlightLandedListeners) listener(target);
}

export function notifyVimHighlightBottomLanded(view?: Window): void {
  const target: VimHighlightLandedTarget = { kind: "bottom" };
  for (const listener of windowBridges(view).highlightLandedListeners) listener(target);
}

export function subscribeVimHighlightLanded(
  listener: (target: VimHighlightLandedTarget) => void,
  view?: Window,
): () => void {
  const bridges = windowBridges(view);
  bridges.highlightLandedListeners.add(listener);
  return () => {
    bridges.highlightLandedListeners.delete(listener);
  };
}

export function registerChatVimBridge(bridge: ChatVimBridge, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.chat = bridge;
  return () => {
    if (bridges.chat === bridge) bridges.chat = null;
  };
}

export function getChatVimBridge(view?: Window): ChatVimBridge | null {
  return windowBridges(view).chat;
}

export function registerTimelineVimBridge(bridge: TimelineVimBridge, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.timeline = bridge;
  notifyTimelineBridgeChange(bridges);
  return () => {
    if (bridges.timeline === bridge) {
      bridges.timeline = null;
      notifyTimelineBridgeChange(bridges);
    }
  };
}

export function getTimelineVimBridge(view?: Window): TimelineVimBridge | null {
  return windowBridges(view).timeline;
}

export function registerThreadFindVimBridge(
  bridge: ThreadFindVimBridge,
  view?: Window,
): () => void {
  const bridges = windowBridges(view);
  bridges.threadFind = bridge;
  return () => {
    if (bridges.threadFind === bridge) bridges.threadFind = null;
  };
}

export function getThreadFindVimBridge(view?: Window): ThreadFindVimBridge | null {
  return windowBridges(view).threadFind;
}

export function registerSidebarVimBridge(bridge: SidebarVimBridge, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.sidebar = bridge;
  return () => {
    if (bridges.sidebar === bridge) bridges.sidebar = null;
  };
}

export function getSidebarVimBridge(view?: Window): SidebarVimBridge | null {
  return windowBridges(view).sidebar;
}

export function registerBotHighlightsVimBridge(
  bridge: BotHighlightsVimBridge,
  view?: Window,
): () => void {
  const bridges = windowBridges(view);
  bridges.botHighlights = bridge;
  return () => {
    if (bridges.botHighlights === bridge) bridges.botHighlights = null;
  };
}

export function getBotHighlightsVimBridge(view?: Window): BotHighlightsVimBridge | null {
  return windowBridges(view).botHighlights;
}
