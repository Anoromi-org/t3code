import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2BotTriageItem,
  OrchestrationV2BotTriagePriority,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { orderBotTriageQueue, parseBotTriageSections } from "@t3tools/shared/botTriage";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { createScrollSpring } from "~/lib/scrollSpring";
import { cn } from "~/lib/utils";
import { notifyVimTriageStepUp, registerBotTriageVimBridge } from "~/vim/vimActionsBridge";
import { getVimTriagePeekOpenStore, setVimModeAndPane, type VimCommand } from "~/vim/vimEngine";
import { useVimCommands } from "~/vim/useVimCommands";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { readThreadTurnItems, useAssistantMessageText } from "../../state/entities";
import ChatMarkdown from "../ChatMarkdown";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BackgroundThreadContext } from "./backgroundThread";
import { TimelineRowCtx } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

const PRIORITY_DOT: Record<OrchestrationV2BotTriagePriority, string> = {
  high: "bg-destructive",
  medium: "bg-warning",
  low: "bg-muted-foreground/60",
};

function PriorityDot(props: { readonly priority: OrchestrationV2BotTriagePriority }) {
  const gt = useGT();
  const label =
    props.priority === "high"
      ? gt({ context: "triage queue priority" })`High`
      : props.priority === "medium"
        ? gt({ context: "triage queue priority" })`Medium`
        : gt({ context: "triage queue priority" })`Low`;
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("block size-2 shrink-0 rounded-full", PRIORITY_DOT[props.priority])}
    />
  );
}

function NewTag(props: { readonly children: ReactNode }) {
  return (
    <Badge size="sm" variant="info" className="shrink-0">
      {props.children}
    </Badge>
  );
}

/** Whether the title is its own text rather than the opening of the excerpt. */
function hasOwnTitle(item: OrchestrationV2BotTriageItem): boolean {
  return item.excerpt.length === 0 || !item.excerpt.startsWith(item.title.replace(/…$/, ""));
}

/** The item's title, or its opening text when the title was only taken from that opening. */
function itemPreview(item: OrchestrationV2BotTriageItem): string {
  return hasOwnTitle(item) ? item.title : item.excerpt;
}

function ItemTimestamp(props: { readonly item: OrchestrationV2BotTriageItem }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {formatShortTimestamp(DateTime.formatIso(props.item.createdAt), timestampFormat)}
    </span>
  );
}
interface BotTriagePreviewEntry {
  readonly item: OrchestrationV2BotTriageItem;
  /** Whether it was picked in the open waiting list, which covers the end of the thread. */
  readonly fromList: boolean;
  /** Ended: it stays in place, fading, while the thread glides back to where it was. */
  readonly leaving: boolean;
}

interface BotTriagePreviewState {
  readonly byThreadKey: Readonly<Record<string, BotTriagePreviewEntry>>;
}

// Scoped per threadKey so concurrent main/pop-out windows never clobber each other, and only
// the matching timeline's preview slot subscribes so hovering never re-renders ChatView.
const useBotTriagePreviewStore = create<BotTriagePreviewState>(() => ({
  byThreadKey: {},
}));

function showBotTriagePreview(
  threadKey: string,
  item: OrchestrationV2BotTriageItem,
  fromList: boolean,
): void {
  const current = useBotTriagePreviewStore.getState().byThreadKey[threadKey];
  if (
    current !== undefined &&
    current.item.id === item.id &&
    current.fromList === fromList &&
    !current.leaving
  ) {
    return;
  }
  useBotTriagePreviewStore.setState((state) => ({
    byThreadKey: {
      ...state.byThreadKey,
      [threadKey]: { item, fromList, leaving: false },
    },
  }));
}

/** Ends the preview; with `restoreScroll` the thread first glides back to where it was. */
function clearBotTriagePreview(threadKey: string, restoreScroll: boolean): void {
  const current = useBotTriagePreviewStore.getState().byThreadKey[threadKey];
  if (current === undefined) return;
  if (restoreScroll) {
    if (!current.leaving) {
      useBotTriagePreviewStore.setState((state) => {
        const latest = state.byThreadKey[threadKey];
        if (latest === undefined || latest.leaving) return state;
        return {
          byThreadKey: {
            ...state.byThreadKey,
            [threadKey]: { ...latest, leaving: true },
          },
        };
      });
    }
    return;
  }
  useBotTriagePreviewStore.setState((state) => {
    if (!(threadKey in state.byThreadKey)) return state;
    const { [threadKey]: _removed, ...rest } = state.byThreadKey;
    return { byThreadKey: rest };
  });
}

function finishBotTriagePreview(threadKey: string): void {
  const current = useBotTriagePreviewStore.getState().byThreadKey[threadKey];
  if (current === undefined || !current.leaving) return;
  useBotTriagePreviewStore.setState((state) => {
    const latest = state.byThreadKey[threadKey];
    if (latest === undefined || !latest.leaving) return state;
    const { [threadKey]: _removed, ...rest } = state.byThreadKey;
    return { byThreadKey: rest };
  });
}

export interface BotTriageRevealRequest {
  readonly requestId: number;
  readonly threadKey: string;
  readonly itemId: string;
}

interface BotTriageRevealStoreState {
  readonly byThreadKey: Readonly<Record<string, BotTriageRevealRequest>>;
  readonly nextRequestId: number;
}

const useBotTriageRevealStore = create<BotTriageRevealStoreState>(() => ({
  byThreadKey: {},
  nextRequestId: 1,
}));

function requestBotTriageReveal(threadRef: ScopedThreadRef, itemId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  useBotTriageRevealStore.setState((state) => ({
    nextRequestId: state.nextRequestId + 1,
    byThreadKey: {
      ...state.byThreadKey,
      [threadKey]: {
        requestId: state.nextRequestId,
        threadKey,
        itemId,
      },
    },
  }));
}

export function clearBotTriageReveal(requestId?: number): void {
  useBotTriageRevealStore.setState((state) => {
    if (requestId === undefined) {
      return Object.keys(state.byThreadKey).length === 0 ? state : { byThreadKey: {} };
    }
    const matchingKey = Object.keys(state.byThreadKey).find(
      (key) => state.byThreadKey[key]?.requestId === requestId,
    );
    if (matchingKey === undefined) return state;
    const { [matchingKey]: _removed, ...rest } = state.byThreadKey;
    return { byThreadKey: rest };
  });
}

export function useBotTriageRevealRequest(threadKey: string): BotTriageRevealRequest | null {
  return useBotTriageRevealStore((state) => state.byThreadKey[threadKey] ?? null);
}

const HOVER_INTENT_MS = 150;
const PREVIEW_TOP_GAP_PX = 48;
const PREVIEW_BOTTOM_GAP_PX = 12;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

/** How far to scroll so the whole preview shows above the Up next edge, its top first. */
function previewScrollDelta(scrollNode: HTMLElement, preview: HTMLElement): number {
  const viewport = scrollNode.getBoundingClientRect();
  const rect = preview.getBoundingClientRect();
  let bottom = viewport.bottom;
  for (const edge of scrollNode.ownerDocument.querySelectorAll("[data-bot-triage-edge]")) {
    const edgeRect = edge.getBoundingClientRect();
    if (edgeRect.right > viewport.left && edgeRect.left < viewport.right) {
      bottom = Math.min(bottom, edgeRect.top);
    }
  }
  return Math.min(
    rect.bottom - (bottom - PREVIEW_BOTTOM_GAP_PX),
    rect.top - (viewport.top + PREVIEW_TOP_GAP_PX),
  );
}

/**
 * The waiting item under the pointer in Up next, shown at the end of the thread as it would read
 * once opened. Showing it scrolls just enough to bring its top into view; clearing it without
 * opening the item scrolls back, unless the user scrolled meanwhile.
 */
export function BotTriagePreviewSlot(props: {
  readonly threadKey: string;
  readonly getScrollNode: () => HTMLElement | null;
}) {
  const ctx = use(TimelineRowCtx);
  const previewEntry = useBotTriagePreviewStore((state) => state.byThreadKey[props.threadKey]);
  const previewed = previewEntry?.item ?? null;
  // An item opened elsewhere, such as on another device, is in the feed now.
  const item =
    previewed !== null && ctx.botTriageWaitingItemIds?.has(previewed.id) === true
      ? previewed
      : null;
  const fromList = previewEntry?.fromList === true;
  const leaving = previewEntry?.leaving === true;
  const blockRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const session = useRef<{
    readonly scrollNode: HTMLElement;
    readonly savedScrollTop: number;
    userScrolled: boolean;
    /** The tallest the preview has been this session; it never shrinks, so neither does the
        thread's scroll height, which would snap the scroll position mid-glide. */
    heightFloor: number;
    readonly spring: ReturnType<typeof createScrollSpring>;
    readonly stop: () => void;
  } | null>(null);
  const itemId = item?.id ?? null;
  const { getScrollNode, threadKey } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- glides the thread's DOM viewport to the preview after it lays out, and back before it goes
  useLayoutEffect(() => {
    if (itemId === null) {
      session.current?.stop();
      session.current = null;
      clearBotTriagePreview(threadKey, false);
      return;
    }
    const scrollNode = getScrollNode();
    if (scrollNode === null) return;
    if (session.current !== null && session.current.scrollNode !== scrollNode) {
      session.current.stop();
      session.current = null;
    }
    if (session.current === null) {
      const ownerDocument = scrollNode.ownerDocument;
      const markScrolled = () => {
        const current = session.current;
        if (current === null) return;
        current.userScrolled = true;
        current.spring.cancel();
        finishBotTriagePreview(threadKey);
      };
      const markKeyScrolled = (event: KeyboardEvent) => {
        if (getVimTriagePeekOpenStore(ownerDocument.defaultView ?? undefined).get()) return;
        const target = event.target instanceof Element ? event.target : null;
        // Keys typed in the composer or moving through the queue list do not scroll the thread.
        if (target?.closest("input, textarea, [contenteditable], [data-bot-triage-edge]")) return;
        if (SCROLL_KEYS.has(event.key)) markScrolled();
      };
      const events = ["wheel", "touchmove", "pointerdown"] as const;
      for (const type of events) scrollNode.addEventListener(type, markScrolled, { passive: true });
      ownerDocument.addEventListener("keydown", markKeyScrolled);
      const spring = createScrollSpring(scrollNode);
      session.current = {
        scrollNode,
        savedScrollTop: scrollNode.scrollTop,
        userScrolled: false,
        heightFloor: 0,
        spring,
        stop: () => {
          spring.cancel();
          for (const type of events) scrollNode.removeEventListener(type, markScrolled);
          ownerDocument.removeEventListener("keydown", markKeyScrolled);
        },
      };
    }
    const current = session.current;
    if (leaving) {
      if (current.userScrolled) finishBotTriagePreview(threadKey);
      else {
        current.spring.scrollTo(current.savedScrollTop, {
          onArrive: () => finishBotTriagePreview(threadKey),
          onCancel: () => finishBotTriagePreview(threadKey),
        });
      }
      return;
    }
    const block = blockRef.current;
    const preview = previewRef.current;
    const spacer = spacerRef.current;
    if (block === null || preview === null || spacer === null) return;
    // The open list floats over the thread's end; room below the preview lets it scroll clear.
    const list = fromList
      ? scrollNode.ownerDocument.querySelector<HTMLElement>('[data-bot-triage-edge="list"]')
      : null;
    spacer.style.height = `${list === null ? 0 : list.offsetHeight + PREVIEW_BOTTOM_GAP_PX}px`;
    current.heightFloor = Math.max(current.heightFloor, preview.offsetHeight);
    block.style.minHeight = `${current.heightFloor}px`;
    const delta = previewScrollDelta(scrollNode, preview);
    if (Math.abs(delta) > 1) current.spring.scrollTo(scrollNode.scrollTop + delta);
    else current.spring.cancel();
  }, [itemId, fromList, leaving, getScrollNode, threadKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the glide and its listeners when the timeline unmounts mid-preview
  useEffect(() => () => session.current?.stop(), []);

  const needsLegacyMessageLookup = item !== null && item.preview === undefined;
  const turnItemId =
    !needsLegacyMessageLookup || ctx.threadRef === null
      ? undefined
      : readThreadTurnItems(ctx.threadRef).find(
          ({ item: turnItem }) =>
            turnItem.type === "assistant_message" && turnItem.messageId === item.messageId,
        )?.item.id;
  const messageText = useAssistantMessageText(ctx.threadRef, turnItemId) ?? "";

  if (item === null) return null;
  const sectionText =
    item.preview ??
    parseBotTriageSections(messageText).find(
      (section) => section.sectionIndex === item.sectionIndex,
    )?.text ??
    (item.excerpt.length > 0 ? item.excerpt : item.title);
  return (
    <div ref={blockRef} data-testid="bot-triage-thread-preview">
      <div ref={previewRef} className="messages-timeline-row-frame">
        <div
          className={cn(
            "chat-content-lane px-1 transition-opacity duration-120",
            leaving && "opacity-0",
          )}
        >
          <div className="flex items-center gap-2 border-t pt-2 text-muted-foreground text-xs">
            <PriorityDot priority={item.priority} />
            <T>Preview</T>
          </div>
          <div className="relative mt-2 max-h-56 overflow-hidden opacity-85">
            <ChatMarkdown
              text={sectionText}
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              streamingId={`triage-preview:${item.id}`}
              lineBreaks={shouldPreserveAssistantLineBreaks(sectionText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-[calc(14rem-2.5rem)] h-10 bg-linear-to-b from-transparent to-background"
            />
          </div>
        </div>
        <div ref={spacerRef} aria-hidden />
      </div>
    </div>
  );
}

/**
 * The bot thread's "Up next" edge, peeking out above the composer: the items still waiting
 * behind the one in the feed. Opening one moves it into the feed; with nothing waiting it is gone.
 */
export function BotTriageUpNext(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bot: OrchestrationV2ThreadBotConfig;
  readonly canOperate: boolean;
  readonly active?: boolean;
  readonly onOpenItem?: (item: OrchestrationV2BotTriageItem) => Promise<void> | void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const backgroundThread = use(BackgroundThreadContext);
  const isForeground = (props.active ?? true) && !backgroundThread;
  const { threadRef } = props;
  const threadKey = scopedThreadKey(threadRef);
  const edgeRef = useRef<HTMLDivElement>(null);
  const rowButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openingTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [listOpen, setListOpen] = useState(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [openingItemId, setOpeningItemId] = useState<string | null>(null);
  const vimKeyset = useClientSettings((settings) => settings.vimKeyset);
  const vimEnabled = vimKeyset !== "off";
  const openItem = useOrchestrationCommand(threadEnvironment.openBotTriageItem, {
    reportFailure: false,
  });
  const waiting = orderBotTriageQueue(props.bot.triageItems ?? []);
  const next = waiting[0];
  const effectiveListOpen = listOpen && waiting.length > 0;
  if (listOpen && waiting.length === 0) {
    setListOpen(false);
    setActiveItemId(null);
  }
  const openingStillWaiting =
    openingItemId !== null && waiting.some((candidate) => candidate.id === openingItemId);
  if (openingItemId !== null && !openingStillWaiting) {
    setOpeningItemId(null);
  }
  const opening = openingStillWaiting;
  const resolvedActiveIndex = (() => {
    if (waiting.length === 0) return 0;
    if (activeItemId !== null) {
      const idx = waiting.findIndex((candidate) => candidate.id === activeItemId);
      if (idx !== -1) return idx;
    }
    return 0;
  })();
  const resolvedActiveItemId = waiting[resolvedActiveIndex]?.id ?? null;

  const focusTimelineAfterTriage = (ownerDocument: Document) => {
    const scroller =
      ownerDocument.querySelector<HTMLElement>(
        '[data-workspace-area="conversation"] [data-workspace-focus-default]',
      ) ?? ownerDocument.querySelector<HTMLElement>(".messages-timeline-scroll");
    scroller?.focus({ preventScroll: true });
    if (vimEnabled) {
      setVimModeAndPane("normal", "timeline", view);
    }
  };

  const endPreview = (restoreScroll: boolean) => {
    clearTimeout(hoverTimer.current);
    clearBotTriagePreview(threadKey, restoreScroll);
  };
  const closeList = useStableCallback(
    (restoreTimelineFocus: boolean = false, restorePreviewScroll: boolean = true) => {
      setListOpen(false);
      setActiveItemId(null);
      if (isForeground) getVimTriagePeekOpenStore(view).set(false);
      endPreview(restorePreviewScroll);
      if (restoreTimelineFocus) {
        const ownerDocument = edgeRef.current?.ownerDocument ?? view.document;
        focusTimelineAfterTriage(ownerDocument);
      }
    },
  );
  const openList = useStableCallback(() => {
    if (waiting.length === 0) return;
    const first = waiting[0];
    setActiveItemId(first?.id ?? null);
    setListOpen(true);
    if (isForeground) getVimTriagePeekOpenStore(view).set(true);
    clearTimeout(hoverTimer.current);
    if (first !== undefined) {
      showBotTriagePreview(threadKey, first, true);
    }
  });
  const stepUpToTimeline = useStableCallback(() => {
    // Stepping up into the timeline reveals the final block instead of restoring pre-preview scroll.
    closeList(true, false);
    notifyVimTriageStepUp(view);
  });
  const focusWaitingRow = useStableCallback((nextIndex: number) => {
    if (waiting.length === 0) return;
    const clamped = Math.max(0, Math.min(nextIndex, waiting.length - 1));
    const targetItem = waiting[clamped];
    setActiveItemId(targetItem?.id ?? null);
    if (targetItem !== undefined) {
      showBotTriagePreview(threadKey, targetItem, true);
    }
    const button = rowButtonRefs.current[clamped];
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  });
  const open = useStableCallback(async (item: OrchestrationV2BotTriageItem) => {
    const ownerDocument = edgeRef.current?.ownerDocument ?? view.document;
    setListOpen(false);
    setActiveItemId(null);
    if (isForeground) getVimTriagePeekOpenStore(view).set(false);
    clearTimeout(hoverTimer.current);
    const previewEntry = useBotTriagePreviewStore.getState().byThreadKey[threadKey];
    // Hold a matching bottom preview in place until the appended card swaps into the same spot.
    if (previewEntry?.item.id === item.id) {
      showBotTriagePreview(threadKey, item, false);
    } else {
      clearBotTriagePreview(threadKey, false);
    }
    if (vimEnabled) {
      focusTimelineAfterTriage(ownerDocument);
    }
    clearTimeout(openingTimeout.current);
    setOpeningItemId(item.id);
    if (props.onOpenItem !== undefined) {
      await props.onOpenItem(item);
      setOpeningItemId((current) => (current === item.id ? null : current));
      return;
    }
    const result = await openItem({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, itemId: item.id },
    });
    if (result._tag === "Success") {
      requestBotTriageReveal(threadRef, item.id);
      // Keep the item locked until the projection removes it from waiting (bounded reconciliation cap).
      openingTimeout.current = setTimeout(() => {
        setOpeningItemId((current) => (current === item.id ? null : current));
      }, 5_000);
      return;
    }
    setOpeningItemId((current) => (current === item.id ? null : current));
    clearBotTriagePreview(threadKey, false);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not open the next item")),
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  });

  const isBridgeAvailableStable = useStableCallback(() => waiting.length > 0);
  const isPeekOpenStable = useStableCallback(() => effectiveListOpen);
  const togglePeekStable = useStableCallback(() => {
    if (effectiveListOpen) closeList(true);
    else openList();
  });
  const openNextStable = useStableCallback(() => {
    if (next !== undefined && props.canOperate && !opening) {
      void open(next);
    }
  });
  const closePeekStable = useStableCallback(() => closeList(true));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers foreground bot triage Peek/Next actions with the Vim bridge
  useEffect(() => {
    if (!isForeground || waiting.length === 0) return;
    return registerBotTriageVimBridge(
      {
        isAvailable: isBridgeAvailableStable,
        isPeekOpen: isPeekOpenStable,
        openPeek: openList,
        togglePeek: togglePeekStable,
        openNext: openNextStable,
        closePeek: closePeekStable,
      },
      view,
    );
  }, [
    isForeground,
    waiting.length,
    isBridgeAvailableStable,
    isPeekOpenStable,
    openList,
    togglePeekStable,
    openNextStable,
    closePeekStable,
    view,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps timeline Vim command gating synchronized with Peek list visibility
  useEffect(() => {
    if (!isForeground) return;
    const peekStore = getVimTriagePeekOpenStore(view);
    peekStore.set(effectiveListOpen);
    return () => {
      peekStore.set(false);
    };
  }, [isForeground, effectiveListOpen, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the active waiting row when the Peek list opens or its active item shifts
  useEffect(() => {
    if (!isForeground || !effectiveListOpen || !vimEnabled || resolvedActiveItemId === null) return;
    const frame = requestAnimationFrame(() => {
      const button = rowButtonRefs.current[resolvedActiveIndex];
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [isForeground, effectiveListOpen, vimEnabled, resolvedActiveItemId, resolvedActiveIndex]);

  const triagePeekCommands: ReadonlyArray<VimCommand> = [
    {
      id: "triageDown",
      group: "move",
      keys: ["t", "j", "ArrowDown"],
      run: (times) => focusWaitingRow(resolvedActiveIndex + (times ?? 1)),
    },
    {
      id: "triageUp",
      group: "move",
      keys: ["n", "k", "ArrowUp"],
      run: (times) => {
        if (resolvedActiveIndex === 0) {
          stepUpToTimeline();
          return;
        }
        focusWaitingRow(resolvedActiveIndex - (times ?? 1));
      },
    },
    {
      id: "top",
      group: "move",
      keys: ["g g"],
      run: () => focusWaitingRow(0),
    },
    {
      id: "bottom",
      group: "move",
      keys: ["G"],
      run: () => focusWaitingRow(waiting.length - 1),
    },
    {
      id: "triageOpen",
      group: "panes",
      keys: ["Enter"],
      run: () => {
        const selected = waiting[resolvedActiveIndex];
        if (selected !== undefined && props.canOperate && !opening) {
          void open(selected);
        }
      },
    },
    {
      id: "triagePeek",
      group: "panes",
      keys: ["g p"],
      run: () => closeList(true),
    },
    {
      id: "triageNext",
      group: "panes",
      keys: ["g n"],
      run: openNextStable,
    },
    {
      id: "cancel",
      group: "select",
      keys: ["Escape"],
      run: () => closeList(true),
    },
  ];
  useVimCommands(triagePeekCommands, isForeground && vimEnabled && effectiveListOpen);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the waiting list on a press outside it or Escape, which arrive as document events
  useEffect(() => {
    if (!effectiveListOpen) return;
    // A pop-out window renders this in its own document.
    const ownerDocument = edgeRef.current?.ownerDocument ?? view.document;
    const OwnerNode = ownerDocument.defaultView?.Node ?? Node;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof OwnerNode && !edgeRef.current?.contains(event.target)) {
        closeList(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeList(vimEnabled);
    };
    ownerDocument.addEventListener("pointerdown", closeOnOutsidePress);
    ownerDocument.addEventListener("keydown", closeOnEscape);
    return () => {
      ownerDocument.removeEventListener("pointerdown", closeOnOutsidePress);
      ownerDocument.removeEventListener("keydown", closeOnEscape);
    };
  }, [effectiveListOpen, closeList, vimEnabled, view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a preview of a thread left behind would otherwise stay in the shared preview store
  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      clearTimeout(openingTimeout.current);
      clearBotTriagePreview(threadKey, false);
    },
    [threadKey],
  );

  if (next === undefined) return null;
  // New: arrived after the user last caught up, so while they were reading the feed.
  const openedAt = props.bot.triageOpenedAt;
  const isNew = (item: OrchestrationV2BotTriageItem) =>
    openedAt !== undefined && DateTime.isGreaterThan(item.createdAt, openedAt);
  const newCount = waiting.filter(isNew).length;

  return (
    <div
      ref={edgeRef}
      data-testid="bot-triage-up-next"
      className="relative mx-4"
      onPointerLeave={() => {
        const active = edgeRef.current?.ownerDocument.activeElement ?? null;
        if (effectiveListOpen && active !== null && edgeRef.current?.contains(active)) return;
        endPreview(true);
      }}
    >
      {effectiveListOpen ? (
        <ul
          data-testid="bot-triage-waiting-list"
          data-bot-triage-edge="list"
          className="absolute inset-x-0 bottom-full z-20 mb-1.5 flex max-h-56 flex-col overflow-y-auto rounded-lg border bg-popover p-1.5 text-popover-foreground text-xs shadow-lg"
        >
          {waiting.map((item, index) => (
            <li key={item.id}>
              <button
                ref={(node) => {
                  rowButtonRefs.current[index] = node;
                }}
                type="button"
                disabled={!props.canOperate || opening}
                data-triage-row-active={
                  vimEnabled && index === resolvedActiveIndex ? "true" : undefined
                }
                className={cn(
                  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent disabled:cursor-default",
                  vimEnabled && index === resolvedActiveIndex && "bg-accent",
                )}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "mouse") return;
                  clearTimeout(hoverTimer.current);
                  setActiveItemId(item.id);
                  showBotTriagePreview(threadKey, item, true);
                }}
                onFocus={() => {
                  setActiveItemId(item.id);
                  showBotTriagePreview(threadKey, item, true);
                }}
                onClick={() => void open(item)}
              >
                <PriorityDot priority={item.priority} />
                <span className="min-w-0 flex-1 truncate text-foreground">{itemPreview(item)}</span>
                {isNew(item) ? (
                  <NewTag>
                    <T>New</T>
                  </NewTag>
                ) : null}
                <ItemTimestamp item={item} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div
        data-bot-triage-edge="bar"
        className="flex min-w-0 items-center gap-1 rounded-t-lg border border-b-0 bg-card py-1 ps-3 pe-1 text-xs"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          clearTimeout(hoverTimer.current);
          hoverTimer.current = setTimeout(
            () => showBotTriagePreview(threadKey, next, effectiveListOpen),
            HOVER_INTENT_MS,
          );
        }}
      >
        <button
          type="button"
          data-testid="bot-triage-peek"
          aria-expanded={effectiveListOpen}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
          onClick={() => {
            if (effectiveListOpen) {
              closeList(false);
              return;
            }
            setActiveItemId(next.id);
            setListOpen(true);
            clearTimeout(hoverTimer.current);
            // Keep a preview already showing clear of the list that now covers the thread's end.
            if (
              useBotTriagePreviewStore.getState().byThreadKey[threadKey] !== undefined ||
              vimEnabled
            ) {
              showBotTriagePreview(threadKey, next, true);
            }
          }}
        >
          <PriorityDot priority={next.priority} />
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {gt`${{ count: waiting.length }} more ·`}
          </span>
          <span data-testid="bot-triage-next" className="truncate font-medium text-foreground">
            {itemPreview(next)}
          </span>
          {newCount > 0 ? <NewTag>{gt`+${{ count: newCount }} new`}</NewTag> : null}
          <span className="ms-auto inline-flex shrink-0 items-center gap-1 ps-2 text-muted-foreground">
            {effectiveListOpen ? (
              <>
                <T>Close</T>
                <ChevronDownIcon aria-hidden className="size-3.5" />
              </>
            ) : (
              <>
                <T>Peek</T>
                <ChevronUpIcon aria-hidden className="size-3.5" />
              </>
            )}
          </span>
        </button>
        <Button
          type="button"
          size="xs"
          data-testid="bot-triage-open-next"
          disabled={!props.canOperate || opening}
          onClick={() => void open(next)}
        >
          <T>Next</T>
        </Button>
      </div>
    </div>
  );
}

export function BotTriageSection(props: { readonly itemId: string; readonly children: ReactNode }) {
  return (
    <div data-triage-item-id={props.itemId} className="scroll-mt-16 not-first:mt-4">
      {props.children}
    </div>
  );
}
