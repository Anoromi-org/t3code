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

export interface BotTriageVimBridge {
  readonly isAvailable: () => boolean;
  readonly isPeekOpen: () => boolean;
  readonly openPeek: () => void;
  readonly togglePeek: () => void;
  readonly openNext: () => void;
  readonly closePeek: () => void;
}

export interface VimTriageOpenedTarget {
  readonly rowId: string;
  readonly sectionId?: string | undefined;
}

interface WindowVimBridges {
  chat: ChatVimBridge | null;
  timeline: TimelineVimBridge | null;
  threadFind: ThreadFindVimBridge | null;
  sidebar: SidebarVimBridge | null;
  botTriage: BotTriageVimBridge | null;
  readonly timelineListeners: Set<() => void>;
  readonly triageOpenedListeners: Set<(target: VimTriageOpenedTarget) => void>;
  readonly triageStepUpListeners: Set<() => void>;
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
    botTriage: null,
    timelineListeners: new Set(),
    triageOpenedListeners: new Set(),
    triageStepUpListeners: new Set(),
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

export function notifyVimTriageItemOpened(rowId: string, sectionId?: string, view?: Window): void {
  const target: VimTriageOpenedTarget = sectionId === undefined ? { rowId } : { rowId, sectionId };
  for (const listener of windowBridges(view).triageOpenedListeners) listener(target);
}

export function subscribeVimTriageItemOpened(
  listener: (target: VimTriageOpenedTarget) => void,
  view?: Window,
): () => void {
  const bridges = windowBridges(view);
  bridges.triageOpenedListeners.add(listener);
  return () => {
    bridges.triageOpenedListeners.delete(listener);
  };
}

export function notifyVimTriageStepUp(view?: Window): void {
  for (const listener of windowBridges(view).triageStepUpListeners) listener();
}

export function subscribeVimTriageStepUp(listener: () => void, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.triageStepUpListeners.add(listener);
  return () => {
    bridges.triageStepUpListeners.delete(listener);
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

export function registerBotTriageVimBridge(bridge: BotTriageVimBridge, view?: Window): () => void {
  const bridges = windowBridges(view);
  bridges.botTriage = bridge;
  return () => {
    if (bridges.botTriage === bridge) bridges.botTriage = null;
  };
}

export function getBotTriageVimBridge(view?: Window): BotTriageVimBridge | null {
  return windowBridges(view).botTriage;
}
