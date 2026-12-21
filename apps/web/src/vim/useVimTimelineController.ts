import { msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { observeResize } from "~/lib/observeResize";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { toastManager } from "~/components/ui/toast";
import {
  getBotTriageVimBridge,
  getChatVimBridge,
  getThreadFindVimBridge,
  getTimelineVimBridge,
  subscribeTimelineBridgeChange,
  subscribeVimTriageItemOpened,
  subscribeVimTriageStepUp,
  type VimTriageOpenedTarget,
} from "./vimActionsBridge";
import {
  clearThreadComposerFocusSuppression,
  getVimRuntimeStore,
  getVimTriagePeekOpenStore,
  isEditableVimTarget,
  isVimOverlayOpen,
  setVimMode,
  setVimModeAndPane,
  setVimPinnedRowIds,
  type VimCommand,
  type VimMode,
} from "./vimEngine";
import { useVimCommands, useVimStore } from "./useVimCommands";
import { VIM_FAST_STEP_MULTIPLIER } from "./vimKeymap";
import {
  blockVisibleText,
  buildCitationFromTimelineSelection,
  clearTimelineVimHighlights,
  discoverTimelineBlocks,
  extractTimelineSelectedText,
  findTimelineBlockFromClick,
  measureTimelineVisibleBand,
  paintTimelineVimHighlights,
  scrollTimelineBlockIntoView,
  syncTimelineOverlayPosition,
  type TimelineBlock,
  type TimelineScrollOptions,
} from "./timelineBlocks";
import {
  clampTextColumn,
  firstNonWhitespaceColumn,
  lastTextColumn,
  stepGraphemeColumn,
  wordColumn,
  type VimTextPosition,
} from "./vimText";
import {
  cancelActiveScrollSpring,
  createScrollSpringController,
  type ScrollSpringController,
} from "~/lib/scrollSpring";

interface TimelineCursorMemory {
  key: string | null;
  index: number;
  column: number;
  anchorKey: string | null;
  anchorRowId: string | null;
  anchorIndex: number;
  anchorColumn: number;
  showCaret: boolean;
}

const INITIAL_CURSOR_MEMORY: TimelineCursorMemory = {
  key: null,
  index: 0,
  column: 0,
  anchorKey: null,
  anchorRowId: null,
  anchorIndex: 0,
  anchorColumn: 0,
  showCaret: false,
};

const TIMELINE_INTERACTIVE_CLICK_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[contenteditable]:not([contenteditable="false"])',
  "[data-assistant-citation-chip]",
  "[data-bot-triage-edge]",
  '[data-testid="bot-triage-thread-preview"]',
].join(", ");

const CLICK_DRAG_THRESHOLD_PX = 5;

function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

function resolveBlockIndex(
  blocks: ReadonlyArray<TimelineBlock>,
  key: string | null,
  fallbackIndex: number,
): number {
  if (blocks.length === 0) return -1;
  if (key !== null) {
    const byKey = blocks.findIndex((block) => block.key === key);
    if (byKey !== -1) return byKey;
  }
  return Math.max(0, Math.min(fallbackIndex, blocks.length - 1));
}

function pickInitialVisibleBlockIndex(
  viewport: HTMLElement,
  blocks: ReadonlyArray<TimelineBlock>,
  bottomInset = 0,
): number {
  if (blocks.length === 0) return -1;
  const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
  const band = scroller ? measureTimelineVisibleBand(viewport, scroller, bottomInset) : null;
  const boundsTop = band ? band.scrollerTop : viewport.getBoundingClientRect().top;
  const boundsBottom = band ? band.scrollerBottom : viewport.getBoundingClientRect().bottom;
  // Prefer the last visible assistant block above the composer, otherwise the last block in view.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!;
    const rect = block.element.getBoundingClientRect();
    if (rect.bottom > boundsTop && rect.top < boundsBottom && block.citationSource !== null) {
      return i;
    }
  }
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const rect = blocks[i]!.element.getBoundingClientRect();
    if (rect.bottom > boundsTop && rect.top < boundsBottom) {
      return i;
    }
  }
  return blocks.length - 1;
}

function pickVisibleBlockInBand(
  viewport: HTMLElement,
  blocks: ReadonlyArray<TimelineBlock>,
  targetRatio: number,
  bottomInset = 0,
): number {
  if (blocks.length === 0) return -1;
  const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
  const band = scroller ? measureTimelineVisibleBand(viewport, scroller, bottomInset) : null;
  const topEdge = band ? band.scrollerTop : viewport.getBoundingClientRect().top;
  const bottomEdge = band ? band.scrollerBottom : viewport.getBoundingClientRect().bottom;
  const targetY = band
    ? band.visibleTop + (band.visibleBottom - band.visibleTop) * targetRatio
    : topEdge + (bottomEdge - topEdge) * targetRatio;

  let bestVisibleIndex = -1;
  let bestVisibleDistance = Number.POSITIVE_INFINITY;
  let bestAnyIndex = 0;
  let bestAnyDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < blocks.length; i += 1) {
    const rect = blocks[i]!.element.getBoundingClientRect();
    const center = (rect.top + rect.bottom) / 2;
    const distance = Math.abs(center - targetY);
    if (distance < bestAnyDistance) {
      bestAnyDistance = distance;
      bestAnyIndex = i;
    }
    if (rect.bottom > topEdge + 8 && rect.top < bottomEdge - 8 && distance < bestVisibleDistance) {
      bestVisibleDistance = distance;
      bestVisibleIndex = i;
    }
  }

  return bestVisibleIndex !== -1 ? bestVisibleIndex : bestAnyIndex;
}

function isAssistantTurnBlock(block: TimelineBlock): boolean {
  return (
    (block.rowKind === "message" && block.messageRole === "assistant") ||
    block.rowKind === "sent-message" ||
    block.rowKind === "proposed-plan"
  );
}

export function useVimTimelineController(enabled: boolean): {
  readonly syncTimelineHighlight: (scroll?: boolean) => void;
  readonly clearTimelineHighlight: () => void;
} {
  const m = useMessages();
  const view = useOwnerWindow();
  const doc = view.document;
  const runtimeStore = getVimRuntimeStore(view);
  const runtime = useVimStore(runtimeStore);
  const triagePeekOpen = useVimStore(getVimTriagePeekOpenStore(view));
  const memoryRef = useRef<TimelineCursorMemory>({ ...INITIAL_CURSOR_MEMORY });
  const lastThreadKeyRef = useRef<string | null>(null);
  const deferredFrameRef = useRef<number | null>(null);
  const asyncOpIdRef = useRef(0);
  const scrollAnimatorRef = useRef<ScrollSpringController | null>(null);

  const getScrollAnimator = (): ScrollSpringController => {
    if (scrollAnimatorRef.current === null) {
      scrollAnimatorRef.current = createScrollSpringController();
    }
    return scrollAnimatorRef.current;
  };

  const cancelDeferredFrame = () => {
    asyncOpIdRef.current += 1;
    if (deferredFrameRef.current !== null) {
      cancelAnimationFrame(deferredFrameRef.current);
      deferredFrameRef.current = null;
    }
  };

  const getActiveViewport = (): HTMLElement | null => {
    const bridgeViewport = getTimelineVimBridge(view)?.getViewport();
    if (bridgeViewport?.isConnected) return bridgeViewport;
    return doc.querySelector<HTMLElement>('[data-assistant-citation-viewport="true"]');
  };

  const getScrollOptions = (): TimelineScrollOptions => {
    const bridge = getTimelineVimBridge(view);
    return {
      list: bridge?.getListRef() ?? null,
      bottomInset: bridge?.getBottomInset?.() ?? 0,
      notifyNavigate: bridge?.notifyNavigate,
      animator: getScrollAnimator(),
    };
  };

  const syncMemoryThreadKey = () => {
    const threadKey = getTimelineVimBridge(view)?.getThreadKey?.() ?? null;
    if (threadKey !== null && lastThreadKeyRef.current !== threadKey) {
      scrollAnimatorRef.current?.cancel();
      lastThreadKeyRef.current = threadKey;
      memoryRef.current = { ...INITIAL_CURSOR_MEMORY };
      const currentMode = runtimeStore.get().mode;
      if (currentMode === "visual" || currentMode === "visual-line") {
        setVimMode("normal", view);
      }
      setVimPinnedRowIds([], view);
    }
  };

  const clearTimelineHighlight = () => {
    scrollAnimatorRef.current?.cancel();
    cancelDeferredFrame();
    setVimPinnedRowIds([], view);
    clearTimelineVimHighlights(getActiveViewport());
  };

  const resolveVisualAnchorPosition = (
    blocks: ReadonlyArray<TimelineBlock>,
    mem: TimelineCursorMemory,
  ): VimTextPosition | null => {
    if (blocks.length === 0) return null;
    if (mem.anchorKey !== null) {
      const exactIndex = blocks.findIndex((block) => block.key === mem.anchorKey);
      if (exactIndex !== -1) {
        const anchorBlock = blocks[exactIndex]!;
        const anchorText = blockVisibleText(anchorBlock);
        mem.anchorRowId = anchorBlock.rowId;
        mem.anchorIndex = exactIndex;
        mem.anchorColumn = clampTextColumn(anchorText, mem.anchorColumn);
        return { block: exactIndex, column: mem.anchorColumn };
      }
      // Anchor row is currently virtualized off-screen: preserve mem.anchorKey/anchorRowId
      // intact while projecting the visual paint onto the mounted edge in row order.
      const rows = getTimelineVimBridge(view)?.getRows() ?? [];
      if (mem.anchorRowId !== null && rows.length > 0) {
        const anchorRowIdx = rows.findIndex((row) => row.id === mem.anchorRowId);
        const firstMountedIdx = rows.findIndex((row) => row.id === blocks[0]!.rowId);
        if (anchorRowIdx !== -1 && firstMountedIdx !== -1 && anchorRowIdx < firstMountedIdx) {
          return { block: 0, column: 0 };
        }
        const lastBlock = blocks[blocks.length - 1]!;
        const lastMountedIdx = rows.findIndex((row) => row.id === lastBlock.rowId);
        if (anchorRowIdx !== -1 && lastMountedIdx !== -1 && anchorRowIdx > lastMountedIdx) {
          return {
            block: blocks.length - 1,
            column: lastTextColumn(blockVisibleText(lastBlock)),
          };
        }
      }
      const fallbackIdx = Math.max(0, Math.min(mem.anchorIndex, blocks.length - 1));
      return {
        block: fallbackIdx,
        column: clampTextColumn(blockVisibleText(blocks[fallbackIdx]!), mem.anchorColumn),
      };
    }
    const anchorIndex = resolveBlockIndex(blocks, null, mem.anchorIndex);
    if (anchorIndex < 0) return null;
    const anchorBlock = blocks[anchorIndex]!;
    mem.anchorKey = anchorBlock.key;
    mem.anchorRowId = anchorBlock.rowId;
    mem.anchorIndex = anchorIndex;
    mem.anchorColumn = clampTextColumn(blockVisibleText(anchorBlock), mem.anchorColumn);
    return { block: anchorIndex, column: mem.anchorColumn };
  };

  const paintCurrent = (
    viewport: HTMLElement,
    blocks: ReadonlyArray<TimelineBlock>,
    mode: VimMode,
    scroll = false,
  ) => {
    syncMemoryThreadKey();
    if (blocks.length === 0) {
      setVimPinnedRowIds([], view);
      clearTimelineVimHighlights(viewport);
      return;
    }
    const mem = memoryRef.current;
    const bottomInset = getTimelineVimBridge(view)?.getBottomInset?.() ?? 0;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    if (index < 0) return;

    const active = blocks[index]!;
    const text = blockVisibleText(active);
    mem.key = active.key;
    mem.index = index;
    mem.column = clampTextColumn(text, mem.column);

    let anchor: VimTextPosition | null = null;
    if (mode === "visual" || mode === "visual-line") {
      anchor = resolveVisualAnchorPosition(blocks, mem);
      setVimPinnedRowIds(
        mem.anchorRowId && mem.anchorRowId !== active.rowId
          ? [mem.anchorRowId, active.rowId]
          : [active.rowId],
        view,
      );
    } else {
      setVimPinnedRowIds([], view);
    }

    paintTimelineVimHighlights({
      viewport,
      blocks,
      mode,
      cursor: { block: index, column: mem.column },
      anchor,
      showCaret: mem.showCaret,
    });

    if (scroll) {
      scrollTimelineBlockIntoView(viewport, active.element, scrollBehavior(), getScrollOptions());
    }
  };

  const syncTimelineHighlight = (scroll = false) => {
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    paintCurrent(viewport, blocks, runtimeStore.get().mode, scroll);
  };

  const selectBlock = (
    viewport: HTMLElement,
    blocks: ReadonlyArray<TimelineBlock>,
    nextIndex: number,
    options?: {
      readonly column?: number;
      readonly showCaret?: boolean;
      readonly behavior?: ScrollBehavior;
      readonly scroll?: boolean;
    },
  ) => {
    if (blocks.length === 0) return;
    const clamped = Math.max(0, Math.min(nextIndex, blocks.length - 1));
    const block = blocks[clamped]!;
    const text = blockVisibleText(block);
    const mem = memoryRef.current;
    mem.key = block.key;
    mem.index = clamped;
    mem.column = clampTextColumn(text, options?.column ?? mem.column);
    if (options?.showCaret !== undefined) mem.showCaret = options.showCaret;
    const mode = runtimeStore.get().mode;
    paintCurrent(viewport, blocks, mode, false);
    if (options?.scroll !== false) {
      scrollTimelineBlockIntoView(
        viewport,
        block.element,
        options?.behavior ?? scrollBehavior(),
        getScrollOptions(),
      );
    }
  };

  const moveBlock = (delta: number) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) {
      if (delta > 0 && runtimeStore.get().mode === "normal") {
        const triageBridge = getBotTriageVimBridge(view);
        if (triageBridge?.isAvailable() && !triageBridge.isPeekOpen()) {
          scrollAnimatorRef.current?.cancel();
          triageBridge.openPeek();
        }
      }
      return;
    }
    const bridge = getTimelineVimBridge(view);
    const bottomInset = bridge?.getBottomInset?.() ?? 0;
    const mem = memoryRef.current;
    const currentIndex =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const targetIndex = currentIndex + delta;

    // When stepping beyond mounted rows, advance the continuous spring target smoothly instead of snapping.
    const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
    const animator = getScrollAnimator();
    const effectiveScrollTop = scroller
      ? (animator.getTargetTop(scroller) ?? scroller.scrollTop)
      : 0;
    const maxScroll = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;

    // Stepping down past the very last timeline block in Normal mode enters the Bot Triage Up-Next cards.
    if (delta > 0 && currentIndex === blocks.length - 1 && runtimeStore.get().mode === "normal") {
      const triageBridge = getBotTriageVimBridge(view);
      if (triageBridge?.isAvailable() && !triageBridge.isPeekOpen()) {
        const rows = bridge?.getRows() ?? [];
        const lastBlock = blocks[blocks.length - 1]!;
        let hasMoreBelow = false;
        if (rows.length > 0) {
          const lastBlockRowIdx = rows.findIndex((row) => row.id === lastBlock.rowId);
          if (lastBlockRowIdx !== -1) {
            for (let i = lastBlockRowIdx + 1; i < rows.length; i += 1) {
              const candidateRow = rows[i]!;
              if (candidateRow.kind === "assistant-meta") continue;
              const mounted = viewport.querySelector(
                `[data-timeline-row-id="${CSS.escape(candidateRow.id)}"]`,
              );
              if (!mounted) {
                hasMoreBelow = true;
                break;
              }
            }
          }
        }
        if (!hasMoreBelow && scroller) {
          const band = measureTimelineVisibleBand(viewport, scroller, bottomInset);
          const lastRect = lastBlock.element.getBoundingClientRect();
          const projectedBottom = lastRect.bottom - (effectiveScrollTop - scroller.scrollTop);
          hasMoreBelow =
            projectedBottom > band.scrollerBottom + 8 && effectiveScrollTop < maxScroll - 2;
        }
        if (!hasMoreBelow) {
          scrollAnimatorRef.current?.cancel();
          triageBridge.openPeek();
          return;
        }
      }
    }
    if (
      scroller &&
      ((targetIndex < 0 && effectiveScrollTop > 2) ||
        (targetIndex >= blocks.length && effectiveScrollTop < maxScroll - 2))
    ) {
      const band = measureTimelineVisibleBand(viewport, scroller, bottomInset);
      const stepFactor = Math.abs(delta) >= VIM_FAST_STEP_MULTIPLIER ? 0.65 : 0.4;
      const stepPx = Math.max(140, Math.round(band.usableHeight * stepFactor));
      const nextTop = Math.max(
        0,
        Math.min(maxScroll, effectiveScrollTop + (delta > 0 ? stepPx : -stepPx)),
      );
      const opId = asyncOpIdRef.current;
      const targetRatio = delta > 0 ? 0.65 : 0.35;
      bridge?.notifyNavigate?.();
      bridge?.getListRef()?.cancelScroll();

      const updateVisibleCursor = (isArrival: boolean) => {
        if (opId !== asyncOpIdRef.current) return;
        const refreshed = discoverTimelineBlocks(viewport);
        if (refreshed.length === 0) return;
        let nextIdx: number;
        if (isArrival && nextTop <= 2) {
          nextIdx = 0;
        } else if (isArrival && nextTop >= maxScroll - 2) {
          nextIdx = refreshed.length - 1;
        } else {
          nextIdx = pickVisibleBlockInBand(viewport, refreshed, targetRatio, bottomInset);
        }
        if (nextIdx < 0) return;
        selectBlock(viewport, refreshed, nextIdx, { showCaret: false, scroll: false });
      };

      const immediate = scrollBehavior() === "auto";
      animator.scrollTo(scroller, nextTop, {
        immediate,
        onFrame: () => {
          const activeEl = viewport.querySelector<HTMLElement>('[data-vim-cursor="true"]');
          const activeRect = activeEl?.getBoundingClientRect();
          if (
            !activeEl ||
            !activeRect ||
            activeRect.bottom < band.scrollerTop + 12 ||
            activeRect.top > band.scrollerBottom - 12
          ) {
            updateVisibleCursor(false);
          } else {
            syncTimelineOverlayPosition(viewport);
          }
        },
        onArrive: () => {
          updateVisibleCursor(true);
          if (immediate) {
            // LegendList mounts newly revealed virtualized rows asynchronously after scrollTop changes.
            deferredFrameRef.current = requestAnimationFrame(() => {
              deferredFrameRef.current = null;
              updateVisibleCursor(true);
            });
          }
        },
      });
      return;
    }

    // LegendList pins the first and last message rows even when intervening history is virtualized
    // out. Materialize the nearest unmounted eligible row instead of jumping across a gap.
    const clampedTargetIndex = Math.max(0, Math.min(targetIndex, blocks.length - 1));
    const currentBlock = blocks[currentIndex]!;
    const candidateBlock = blocks[clampedTargetIndex]!;
    const rows = bridge?.getRows() ?? [];
    const list = bridge?.getListRef() ?? null;
    if (
      delta !== 0 &&
      list !== null &&
      rows.length > 0 &&
      currentBlock.rowId !== candidateBlock.rowId
    ) {
      const currentRowIdx = rows.findIndex((row) => row.id === currentBlock.rowId);
      const candidateRowIdx = rows.findIndex((row) => row.id === candidateBlock.rowId);
      const stepDir: 1 | -1 = delta > 0 ? 1 : -1;
      if (
        currentRowIdx !== -1 &&
        candidateRowIdx !== -1 &&
        Math.sign(candidateRowIdx - currentRowIdx) === stepDir
      ) {
        const mountedRowIds = new Set(blocks.map((block) => block.rowId));
        for (const el of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
          const id = el.dataset.timelineRowId;
          if (id) mountedRowIds.add(id);
        }
        let gapRowIdx = -1;
        for (let i = currentRowIdx + stepDir; i !== candidateRowIdx; i += stepDir) {
          const candidateRow = rows[i]!;
          if (candidateRow.kind === "assistant-meta") continue;
          if (!mountedRowIds.has(candidateRow.id)) {
            gapRowIdx = i;
            break;
          }
        }
        if (gapRowIdx !== -1) {
          const targetRowId = rows[gapRowIdx]!.id;
          const opId = asyncOpIdRef.current;
          scrollAnimatorRef.current?.cancel();
          bridge?.notifyNavigate?.();
          list.cancelScroll();
          const settleGapRow = (attemptsLeft: number) => {
            deferredFrameRef.current = requestAnimationFrame(() => {
              deferredFrameRef.current = null;
              if (opId !== asyncOpIdRef.current) return;
              const refreshed = discoverTimelineBlocks(viewport);
              const blockIdx =
                stepDir === 1
                  ? refreshed.findIndex((block) => block.rowId === targetRowId)
                  : refreshed.findLastIndex((block) => block.rowId === targetRowId);
              if (blockIdx !== -1) {
                selectBlock(viewport, refreshed, blockIdx, {
                  column: 0,
                  showCaret: false,
                  behavior: "auto",
                });
                return;
              }
              const targetDomMounted = Array.from(
                viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
              ).some((el) => el.dataset.timelineRowId === targetRowId);
              if (!targetDomMounted && attemptsLeft > 0) {
                settleGapRow(attemptsLeft - 1);
                return;
              }
              if (refreshed.length === 0) return;
              const rowOrder = new Map(rows.map((row, idx) => [row.id, idx] as const));
              const fallbackIdx =
                stepDir === 1
                  ? refreshed.findIndex((block) => (rowOrder.get(block.rowId) ?? -1) > gapRowIdx)
                  : refreshed.findLastIndex((block) => {
                      const idx = rowOrder.get(block.rowId);
                      return idx !== undefined && idx < gapRowIdx;
                    });
              if (fallbackIdx !== -1) {
                selectBlock(viewport, refreshed, fallbackIdx, {
                  column: 0,
                  showCaret: false,
                  behavior: "auto",
                });
              }
            });
          };
          void Promise.resolve(
            list.scrollToIndex({ index: gapRowIdx, animated: false, viewOffset: 96 }),
          ).finally(() => {
            if (opId !== asyncOpIdRef.current) return;
            settleGapRow(4);
          });
          return;
        }
      }
    }

    selectBlock(viewport, blocks, targetIndex, { showCaret: false });
  };

  const moveColumn = (kind: "left" | "right" | "start" | "end", times = 1) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const bottomInset = getTimelineVimBridge(view)?.getBottomInset?.() ?? 0;
    const mem = memoryRef.current;
    const currentIndex =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const block = blocks[currentIndex]!;
    const text = blockVisibleText(block);
    let nextColumn = mem.column;
    if (kind === "left") nextColumn = stepGraphemeColumn(text, mem.column, -times);
    else if (kind === "right") nextColumn = stepGraphemeColumn(text, mem.column, times);
    else if (kind === "start") nextColumn = firstNonWhitespaceColumn(text);
    else if (kind === "end") nextColumn = lastTextColumn(text);
    selectBlock(viewport, blocks, currentIndex, { column: nextColumn, showCaret: true });
  };

  const moveWord = (direction: 1 | -1, big: boolean, times = 1) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const bottomInset = getTimelineVimBridge(view)?.getBottomInset?.() ?? 0;
    const mem = memoryRef.current;
    let index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    let col = mem.column;

    for (let step = 0; step < times; step += 1) {
      const text = blockVisibleText(blocks[index]!);
      const nextCol = wordColumn(text, col, direction, big);
      if (nextCol !== null) {
        col = nextCol;
        continue;
      }
      if (direction === 1 && index + 1 < blocks.length) {
        index += 1;
        col = firstNonWhitespaceColumn(blockVisibleText(blocks[index]!));
      } else if (direction === -1 && index > 0) {
        index -= 1;
        col = lastTextColumn(blockVisibleText(blocks[index]!));
      } else {
        col = direction === 1 ? lastTextColumn(text) : 0;
        break;
      }
    }

    selectBlock(viewport, blocks, index, { column: col, showCaret: true });
  };

  const scrollHalfPage = (direction: 1 | -1, times = 1) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
    if (!scroller) {
      moveBlock(direction * VIM_FAST_STEP_MULTIPLIER * times);
      return;
    }
    const bridge = getTimelineVimBridge(view);
    const bottomInset = bridge?.getBottomInset?.() ?? 0;
    const band = measureTimelineVisibleBand(viewport, scroller, bottomInset);
    const animator = getScrollAnimator();
    const baseTop = animator.getTargetTop(scroller) ?? scroller.scrollTop;
    const halfPage = Math.max(160, Math.round(band.usableHeight * 0.5)) * direction * times;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const targetTop = Math.max(0, Math.min(maxScroll, baseTop + halfPage));

    if (!animator.isAnimating(scroller) && Math.abs(targetTop - baseTop) < 2) {
      const blocks = discoverTimelineBlocks(viewport);
      if (blocks.length > 0) {
        selectBlock(viewport, blocks, direction === 1 ? blocks.length - 1 : 0, {
          showCaret: false,
        });
      }
      return;
    }

    const opId = asyncOpIdRef.current;
    const targetRatio = direction === 1 ? 0.55 : 0.4;
    bridge?.notifyNavigate?.();
    bridge?.getListRef()?.cancelScroll();

    const landCursorInView = (isArrival: boolean) => {
      if (opId !== asyncOpIdRef.current) return;
      const blocks = discoverTimelineBlocks(viewport);
      if (blocks.length === 0) return;
      let bestIndex: number;
      if (isArrival && targetTop <= 2) {
        bestIndex = 0;
      } else if (isArrival && targetTop >= maxScroll - 2) {
        bestIndex = blocks.length - 1;
      } else {
        bestIndex = pickVisibleBlockInBand(viewport, blocks, targetRatio, bottomInset);
      }
      if (bestIndex < 0) return;
      selectBlock(viewport, blocks, bestIndex, {
        showCaret: false,
        scroll: false,
      });
    };

    const immediate = scrollBehavior() === "auto";
    animator.scrollTo(scroller, targetTop, {
      smoothTime: 0.08,
      immediate,
      onFrame: () => {
        const activeEl = viewport.querySelector<HTMLElement>('[data-vim-cursor="true"]');
        const activeRect = activeEl?.getBoundingClientRect();
        if (
          !activeEl ||
          !activeRect ||
          activeRect.bottom < band.scrollerTop + 12 ||
          activeRect.top > band.scrollerBottom - 12
        ) {
          landCursorInView(false);
        } else {
          syncTimelineOverlayPosition(viewport);
        }
      },
      onArrive: () => {
        landCursorInView(true);
        if (immediate) {
          // LegendList mounts newly revealed virtualized rows asynchronously after scrollTop changes.
          deferredFrameRef.current = requestAnimationFrame(() => {
            deferredFrameRef.current = null;
            landCursorInView(true);
          });
        }
      },
    });
  };

  const jumpEdge = (edge: "top" | "bottom") => {
    scrollAnimatorRef.current?.cancel();
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const bridge = getTimelineVimBridge(view);
    const list = bridge?.getListRef();
    const rows = bridge?.getRows() ?? [];
    const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
    cancelActiveScrollSpring(scroller);
    const wasAtEdge =
      !scroller ||
      (edge === "top"
        ? scroller.scrollTop <= 2
        : scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2);

    bridge?.notifyNavigate?.();
    const opId = asyncOpIdRef.current;

    let scrollPromise: Promise<unknown> = Promise.resolve();
    if (edge === "top") {
      if (list) {
        list.cancelScroll();
        scrollPromise =
          rows.length > 0
            ? Promise.resolve(list.scrollToIndex({ index: 0, animated: false }))
            : Promise.resolve(list.scrollToOffset({ offset: 0, animated: false }));
      } else {
        scroller?.scrollTo({ top: 0, behavior: "auto" });
      }
    } else if (list) {
      list.cancelScroll();
      scrollPromise = Promise.resolve(list.scrollToEnd({ animated: false }));
    } else if (scroller) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
    }

    const immediateBlocks = discoverTimelineBlocks(viewport);
    if (immediateBlocks.length > 0) {
      selectBlock(viewport, immediateBlocks, edge === "top" ? 0 : immediateBlocks.length - 1, {
        column: 0,
        showCaret: false,
        scroll: false,
      });
    }

    if (wasAtEdge) return;

    const settleEdge = (attemptsLeft: number) => {
      deferredFrameRef.current = requestAnimationFrame(() => {
        deferredFrameRef.current = null;
        if (opId !== asyncOpIdRef.current) return;
        if (scroller) {
          const atTop = scroller.scrollTop <= 2;
          const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
          if (edge === "top" && !atTop && attemptsLeft > 0) {
            if (list) void list.scrollToOffset({ offset: 0, animated: false });
            else scroller.scrollTo({ top: 0, behavior: "auto" });
            settleEdge(attemptsLeft - 1);
            return;
          }
          if (edge === "bottom" && !atBottom && attemptsLeft > 0) {
            if (list) void list.scrollToEnd({ animated: false });
            else scroller.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
            settleEdge(attemptsLeft - 1);
            return;
          }
        }
        const blocks = discoverTimelineBlocks(viewport);
        if (blocks.length === 0) {
          if (attemptsLeft > 0) settleEdge(attemptsLeft - 1);
          return;
        }
        const targetIndex = edge === "top" ? 0 : blocks.length - 1;
        selectBlock(viewport, blocks, targetIndex, {
          column: 0,
          showCaret: false,
          behavior: "auto",
          scroll: edge === "bottom",
        });
      });
    };

    void scrollPromise.finally(() => {
      if (opId !== asyncOpIdRef.current) return;
      settleEdge(6);
    });
  };

  const jumpAssistantTurn = (direction: 1 | -1, times = 1) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const bridge = getTimelineVimBridge(view);
    const bottomInset = bridge?.getBottomInset?.() ?? 0;
    const mem = memoryRef.current;
    const currentIndex =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const currentRowId = blocks[currentIndex]?.rowId ?? null;

    // Collect first block of each distinct assistant turn row currently mounted.
    const turnStarts: number[] = [];
    let lastRowId: string | null = null;
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      if (!isAssistantTurnBlock(block)) continue;
      if (block.rowId !== lastRowId) {
        turnStarts.push(i);
        lastRowId = block.rowId;
      }
    }

    const rows = bridge?.getRows() ?? [];
    const list = bridge?.getListRef();
    const canSearchRows = rows.length > 0 && list != null && currentRowId !== null;

    if (!canSearchRows) {
      if (direction === 1) {
        const upcoming = turnStarts.filter(
          (idx) => idx > currentIndex && blocks[idx]!.rowId !== currentRowId,
        );
        const target = upcoming[Math.min(times, upcoming.length) - 1];
        if (target !== undefined) {
          selectBlock(viewport, blocks, target, { column: 0, showCaret: false });
        }
      } else {
        const earlier = turnStarts.filter(
          (idx) => idx < currentIndex && blocks[idx]!.rowId !== currentRowId,
        );
        const target = earlier[Math.max(0, earlier.length - times)];
        if (target !== undefined) {
          selectBlock(viewport, blocks, target, { column: 0, showCaret: false });
        }
      }
      return;
    }

    // Resolve against canonical rows so pinned first/last rows never skip virtualized turns.
    const currentRowIndex = rows.findIndex((row) => row.id === currentRowId);
    if (currentRowIndex < 0) return;
    const isAssistantRow = (row: (typeof rows)[number]) =>
      (row.kind === "message" && row.message.role === "assistant") ||
      row.kind === "sent-message" ||
      row.kind === "proposed-plan";
    const opId = asyncOpIdRef.current;

    const scanAssistantRow = (
      startRowIndex: number,
      remainingTurns: number,
      currentBlocks: ReadonlyArray<TimelineBlock>,
    ) => {
      const mountedBlockRowIds = new Set(currentBlocks.map((block) => block.rowId));
      const mountedDomRowIds = new Set<string>();
      for (const el of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
        const id = el.dataset.timelineRowId;
        if (id) mountedDomRowIds.add(id);
      }
      let remaining = remainingTurns;
      let targetRowIndex = -1;
      for (let i = startRowIndex; i >= 0 && i < rows.length; i += direction) {
        const row = rows[i]!;
        if (!isAssistantRow(row)) continue;
        // Skip already-mounted textless rows (e.g. image-only replies) so navigation never stalls.
        if (mountedDomRowIds.has(row.id) && !mountedBlockRowIds.has(row.id)) continue;
        targetRowIndex = i;
        remaining -= 1;
        if (remaining <= 0) break;
      }
      if (targetRowIndex === -1) return;
      const targetRowId = rows[targetRowIndex]!.id;
      const mountedBlockIdx = currentBlocks.findIndex((block) => block.rowId === targetRowId);
      if (mountedBlockIdx !== -1) {
        selectBlock(viewport, currentBlocks, mountedBlockIdx, { column: 0, showCaret: false });
        return;
      }
      scrollAnimatorRef.current?.cancel();
      bridge?.notifyNavigate?.();
      list.cancelScroll();

      const settleRow = (attemptsLeft: number) => {
        deferredFrameRef.current = requestAnimationFrame(() => {
          deferredFrameRef.current = null;
          if (opId !== asyncOpIdRef.current) return;
          const refreshed = discoverTimelineBlocks(viewport);
          const blockIdx = refreshed.findIndex((block) => block.rowId === targetRowId);
          if (blockIdx !== -1) {
            selectBlock(viewport, refreshed, blockIdx, {
              column: 0,
              showCaret: false,
              behavior: "auto",
            });
            return;
          }
          const targetDomMounted = Array.from(
            viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
          ).some((el) => el.dataset.timelineRowId === targetRowId);
          if (!targetDomMounted && attemptsLeft > 0) {
            settleRow(attemptsLeft - 1);
            return;
          }
          scanAssistantRow(targetRowIndex + direction, remaining + 1, refreshed);
        });
      };

      void Promise.resolve(
        list.scrollToIndex({ index: targetRowIndex, animated: false, viewOffset: 96 }),
      ).finally(() => {
        if (opId !== asyncOpIdRef.current) return;
        settleRow(4);
      });
    };

    scanAssistantRow(currentRowIndex + direction, times, blocks);
  };

  const jumpCodeOrFold = (direction: 1 | -1, times = 1) => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const bridge = getTimelineVimBridge(view);
    const bottomInset = bridge?.getBottomInset?.() ?? 0;
    const mem = memoryRef.current;
    const currentIndex =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks, bottomInset)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const currentRowId = blocks[currentIndex]?.rowId ?? null;
    const isTarget = (block: TimelineBlock) => block.kind === "code" || block.kind === "fold";

    const rows = bridge?.getRows() ?? [];
    const list = bridge?.getListRef();
    const mountedRowIds = new Set(blocks.map((block) => block.rowId));
    for (const el of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
      const id = el.dataset.timelineRowId;
      if (id) mountedRowIds.add(id);
    }
    const currentRowIndex = currentRowId ? rows.findIndex((row) => row.id === currentRowId) : -1;
    let remaining = times;
    let found = -1;
    let hitVirtualGap = false;
    let lastContiguousRowIndex = currentRowIndex;
    for (let i = currentIndex + direction; i >= 0 && i < blocks.length; i += direction) {
      const candidateBlock = blocks[i]!;
      if (rows.length > 0 && list != null && lastContiguousRowIndex !== -1) {
        const candidateRowIndex = rows.findIndex((row) => row.id === candidateBlock.rowId);
        if (
          candidateRowIndex !== -1 &&
          candidateRowIndex !== lastContiguousRowIndex &&
          Math.sign(candidateRowIndex - lastContiguousRowIndex) === direction
        ) {
          for (
            let r = lastContiguousRowIndex + direction;
            r !== candidateRowIndex;
            r += direction
          ) {
            if (rows[r]!.kind !== "assistant-meta" && !mountedRowIds.has(rows[r]!.id)) {
              hitVirtualGap = true;
              break;
            }
          }
          if (hitVirtualGap) break;
          lastContiguousRowIndex = candidateRowIndex;
        }
      }
      if (isTarget(candidateBlock)) {
        found = i;
        remaining -= 1;
        if (remaining <= 0) break;
      }
    }
    if (!hitVirtualGap && found !== -1 && remaining <= 0) {
      selectBlock(viewport, blocks, found, { column: 0, showCaret: false });
      return;
    }

    // Fall back to virtualized rows when fewer than `times` folds/code blocks are mounted contiguously.
    if (rows.length === 0 || !list || !currentRowId) {
      if (found !== -1) {
        selectBlock(viewport, blocks, found, { column: 0, showCaret: false });
      }
      return;
    }
    const edgeRowId = direction === 1 ? blocks[blocks.length - 1]!.rowId : blocks[0]!.rowId;
    const startRowIndex =
      lastContiguousRowIndex !== -1
        ? lastContiguousRowIndex
        : rows.findIndex((row) => row.id === edgeRowId);
    if (startRowIndex < 0) {
      if (found !== -1) {
        selectBlock(viewport, blocks, found, { column: 0, showCaret: false });
      }
      return;
    }
    const FENCED_CODE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/m;
    const isCandidateRow = (row: (typeof rows)[number]) =>
      row.kind === "work-toggle" ||
      row.kind === "work-live" ||
      row.kind === "thinking" ||
      row.kind === "turn-fold" ||
      row.kind === "attempt-fold" ||
      (row.kind === "message" && FENCED_CODE_RE.test(row.message.text)) ||
      (row.kind === "proposed-plan" && FENCED_CODE_RE.test(row.proposedPlan.planMarkdown));

    const opId = asyncOpIdRef.current;

    const scanFrom = (nextStartRowIndex: number, blocksRemaining: number) => {
      let candidateRowIndex = -1;
      for (let i = nextStartRowIndex; i >= 0 && i < rows.length; i += direction) {
        if (isCandidateRow(rows[i]!)) {
          candidateRowIndex = i;
          break;
        }
      }
      if (candidateRowIndex === -1) {
        if (found !== -1) {
          selectBlock(viewport, blocks, found, { column: 0, showCaret: false });
        }
        return;
      }
      bridge?.notifyNavigate?.();
      const candidateRowId = rows[candidateRowIndex]!.id;
      scrollAnimatorRef.current?.cancel();
      list.cancelScroll();

      const settleCandidate = (attemptsLeft: number) => {
        deferredFrameRef.current = requestAnimationFrame(() => {
          deferredFrameRef.current = null;
          if (opId !== asyncOpIdRef.current) return;
          const refreshed = discoverTimelineBlocks(viewport);
          const rowMounted =
            refreshed.some((block) => block.rowId === candidateRowId) ||
            Array.from(viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).some(
              (el) => el.dataset.timelineRowId === candidateRowId,
            );
          if (!rowMounted) {
            if (attemptsLeft > 0) {
              settleCandidate(attemptsLeft - 1);
              return;
            }
            scanFrom(candidateRowIndex + direction, blocksRemaining);
            return;
          }
          const matches = refreshed
            .map((block, index) => ({ block, index }))
            .filter(({ block }) => block.rowId === candidateRowId && isTarget(block));
          if (matches.length >= blocksRemaining) {
            const picked =
              direction === 1
                ? matches[blocksRemaining - 1]!
                : matches[matches.length - blocksRemaining]!;
            selectBlock(viewport, refreshed, picked.index, {
              column: 0,
              showCaret: false,
              behavior: "auto",
            });
            return;
          }
          scanFrom(candidateRowIndex + direction, blocksRemaining - matches.length);
        });
      };

      void Promise.resolve(
        list.scrollToIndex({ index: candidateRowIndex, animated: false, viewOffset: 96 }),
      ).finally(() => {
        if (opId !== asyncOpIdRef.current) return;
        settleCandidate(4);
      });
    };

    scanFrom(startRowIndex + direction, remaining);
  };

  const toggleVisual = (nextMode: "visual" | "visual-line") => {
    cancelDeferredFrame();
    const viewport = getActiveViewport();
    if (!viewport) return;
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const currentMode = runtimeStore.get().mode;
    const mem = memoryRef.current;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const block = blocks[index]!;
    mem.key = block.key;
    mem.index = index;
    mem.column = clampTextColumn(blockVisibleText(block), mem.column);

    if (currentMode === nextMode) {
      setVimMode("normal", view);
      paintCurrent(viewport, blocks, "normal", false);
      return;
    }

    if (currentMode !== "visual" && currentMode !== "visual-line") {
      mem.anchorKey = block.key;
      mem.anchorRowId = block.rowId;
      mem.anchorIndex = index;
      mem.anchorColumn = mem.column;
    }
    mem.showCaret = nextMode === "visual";
    setVimMode(nextMode, view);
    paintCurrent(viewport, blocks, nextMode, false);
  };

  const citeCurrent = () => {
    const viewport = getActiveViewport();
    const chatBridge = getChatVimBridge(view);
    const timelineBridge = getTimelineVimBridge(view);
    const threadRef = timelineBridge?.getThreadRef();
    if (!viewport || !chatBridge?.citeAssistantText || !threadRef) return;

    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const mem = memoryRef.current;
    const mode = runtimeStore.get().mode;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const anchor =
      mode === "visual" || mode === "visual-line" ? resolveVisualAnchorPosition(blocks, mem) : null;

    const built = buildCitationFromTimelineSelection({
      viewport,
      threadRef,
      blocks,
      mode,
      cursor: { block: index, column: mem.column },
      anchor,
    });

    if (!built.ok) {
      toastManager.add({
        type: "info",
        title:
          built.reason === "too-long"
            ? m(msg("Selection is too long to cite"))
            : built.reason === "not-assistant"
              ? m(msg("Move cursor onto an assistant response to cite"))
              : m(msg("Nothing selected to cite")),
      });
      return;
    }

    const inserted = chatBridge.citeAssistantText(built.citation, built.sourceAnchor);
    if (inserted) {
      clearThreadComposerFocusSuppression();
      setVimPinnedRowIds([], view);
      clearTimelineVimHighlights(viewport);
      setVimModeAndPane("insert", "composer", view);
      // Let T3 Code's inline citation comment popover keep focus when it opens; otherwise focus the composer.
      queueMicrotask(() => {
        const active = doc.activeElement;
        const alreadyEditing =
          isElementOfAnyWindow(active) &&
          ((active as HTMLElement).isContentEditable || active.matches("input, textarea, select"));
        if (!alreadyEditing) {
          chatBridge.focusComposer();
        }
      });
    }
  };

  const yankCurrent = () => {
    const viewport = getActiveViewport();
    if (!viewport) return;
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const mem = memoryRef.current;
    const mode = runtimeStore.get().mode;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const anchor =
      mode === "visual" || mode === "visual-line" ? resolveVisualAnchorPosition(blocks, mem) : null;

    const text = extractTimelineSelectedText({
      blocks,
      mode,
      cursor: { block: index, column: mem.column },
      anchor,
    });
    if (!text.trim()) return;

    void writeTextToClipboard(text).then(
      () => {
        toastManager.add({
          type: "success",
          title: m(msg("Copied to clipboard")),
        });
      },
      () => {
        toastManager.add({
          type: "error",
          title: m(msg("Couldn't copy to clipboard")),
        });
      },
    );

    if (mode === "visual" || mode === "visual-line") {
      mem.showCaret = false;
      setVimMode("normal", view);
      paintCurrent(viewport, blocks, "normal", false);
    }
  };

  const replyCurrent = () => {
    const viewport = getActiveViewport();
    const chatBridge = getChatVimBridge(view);
    if (!viewport || !chatBridge?.replyToMessage) return;
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const mem = memoryRef.current;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const block = blocks[index];
    const messageId =
      block?.citationSource?.dataset.assistantCitationSource ?? block?.messageId ?? null;
    if (!messageId || !block?.citationSource) {
      toastManager.add({
        type: "info",
        title: m(msg("Move cursor onto an assistant response to reply")),
      });
      return;
    }
    if (chatBridge.replyToMessage(messageId)) {
      clearThreadComposerFocusSuppression();
      setVimPinnedRowIds([], view);
      clearTimelineVimHighlights(viewport);
      setVimModeAndPane("insert", "composer", view);
    }
  };

  const operateFold = (action: "toggle" | "collapse" | "expand") => {
    const viewport = getActiveViewport();
    if (!viewport) return;
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    const mem = memoryRef.current;
    const index =
      mem.key === null
        ? pickInitialVisibleBlockIndex(viewport, blocks)
        : resolveBlockIndex(blocks, mem.key, mem.index);
    const block = blocks[index];
    const button = block?.toggleButton ?? null;
    if (!button) return;
    const expanded = button.getAttribute("aria-expanded") === "true";
    if (action === "collapse" && !expanded) return;
    if (action === "expand" && expanded) return;
    button.click();
    cancelDeferredFrame();
    deferredFrameRef.current = requestAnimationFrame(() => {
      deferredFrameRef.current = null;
      syncTimelineHighlight(false);
    });
  };

  const timelineActive =
    enabled &&
    runtime.pane === "timeline" &&
    (runtime.mode === "normal" || runtime.mode === "visual" || runtime.mode === "visual-line");

  const hasActiveViewport = () => getActiveViewport() !== null;

  const commands: ReadonlyArray<VimCommand> = [
    {
      id: "cursorDown",
      group: "move",
      keys: ["t", "j", "ArrowDown"],
      enabled: hasActiveViewport,
      run: (times) => moveBlock(times ?? 1),
    },
    {
      id: "cursorUp",
      group: "move",
      keys: ["n", "k", "ArrowUp"],
      enabled: hasActiveViewport,
      run: (times) => moveBlock(-(times ?? 1)),
    },
    {
      id: "cursorDownFast",
      group: "move",
      keys: ["T", "J"],
      enabled: hasActiveViewport,
      run: (times) => moveBlock(VIM_FAST_STEP_MULTIPLIER * (times ?? 1)),
    },
    {
      id: "cursorUpFast",
      group: "move",
      keys: ["N", "K"],
      enabled: hasActiveViewport,
      run: (times) => moveBlock(-VIM_FAST_STEP_MULTIPLIER * (times ?? 1)),
    },
    {
      id: "cursorLeft",
      group: "move",
      keys: ["h", "ArrowLeft"],
      enabled: hasActiveViewport,
      run: (times) => moveColumn("left", times ?? 1),
    },
    {
      id: "cursorRight",
      group: "move",
      keys: ["s", "l", "ArrowRight"],
      enabled: hasActiveViewport,
      run: (times) => moveColumn("right", times ?? 1),
    },
    {
      id: "wordNext",
      group: "move",
      keys: ["w"],
      enabled: hasActiveViewport,
      run: (times) => moveWord(1, false, times ?? 1),
    },
    {
      id: "wordBack",
      group: "move",
      keys: ["b"],
      enabled: hasActiveViewport,
      run: (times) => moveWord(-1, false, times ?? 1),
    },
    {
      id: "wordNextBig",
      group: "move",
      keys: ["W"],
      enabled: hasActiveViewport,
      run: (times) => moveWord(1, true, times ?? 1),
    },
    {
      id: "wordBackBig",
      group: "move",
      keys: ["B"],
      enabled: hasActiveViewport,
      run: (times) => moveWord(-1, true, times ?? 1),
    },
    {
      id: "lineStart",
      group: "move",
      keys: ["_", "^"],
      enabled: hasActiveViewport,
      run: () => moveColumn("start"),
    },
    {
      id: "lineEnd",
      group: "move",
      keys: ["-", "$"],
      enabled: hasActiveViewport,
      run: () => moveColumn("end"),
    },
    {
      id: "halfPageDown",
      group: "move",
      keys: ["Ctrl+d"],
      enabled: hasActiveViewport,
      run: (times) => scrollHalfPage(1, times ?? 1),
    },
    {
      id: "halfPageUp",
      group: "move",
      keys: ["Ctrl+u"],
      enabled: hasActiveViewport,
      run: (times) => scrollHalfPage(-1, times ?? 1),
    },
    {
      id: "top",
      group: "move",
      keys: ["g g"],
      enabled: hasActiveViewport,
      run: () => jumpEdge("top"),
    },
    {
      id: "bottom",
      group: "move",
      keys: ["G"],
      enabled: hasActiveViewport,
      run: () => jumpEdge("bottom"),
    },
    {
      id: "turnNext",
      group: "jump",
      keys: ["]"],
      enabled: hasActiveViewport,
      run: (times) => jumpAssistantTurn(1, times ?? 1),
    },
    {
      id: "turnPrevious",
      group: "jump",
      keys: ["["],
      enabled: hasActiveViewport,
      run: (times) => jumpAssistantTurn(-1, times ?? 1),
    },
    {
      id: "blockNext",
      group: "jump",
      keys: ["}"],
      enabled: hasActiveViewport,
      run: (times) => jumpCodeOrFold(1, times ?? 1),
    },
    {
      id: "blockPrevious",
      group: "jump",
      keys: ["{"],
      enabled: hasActiveViewport,
      run: (times) => jumpCodeOrFold(-1, times ?? 1),
    },
    {
      id: "visual",
      group: "select",
      keys: ["v"],
      enabled: hasActiveViewport,
      run: () => toggleVisual("visual"),
    },
    {
      id: "visualLine",
      group: "select",
      keys: ["V"],
      enabled: hasActiveViewport,
      run: () => toggleVisual("visual-line"),
    },
    {
      id: "cite",
      group: "select",
      keys: ["c"],
      enabled: hasActiveViewport,
      run: citeCurrent,
    },
    {
      id: "yank",
      group: "select",
      keys: ["y"],
      enabled: hasActiveViewport,
      run: yankCurrent,
    },
    {
      id: "reply",
      group: "select",
      keys: ["r"],
      enabled: hasActiveViewport,
      run: replyCurrent,
    },
    {
      id: "foldToggle",
      group: "folds",
      keys: ["z a"],
      enabled: hasActiveViewport,
      run: () => operateFold("toggle"),
    },
    {
      id: "foldCollapse",
      group: "folds",
      keys: ["z c"],
      enabled: hasActiveViewport,
      run: () => operateFold("collapse"),
    },
    {
      id: "foldExpand",
      group: "folds",
      keys: ["z o"],
      enabled: hasActiveViewport,
      run: () => operateFold("expand"),
    },
    {
      id: "foldCollapseAll",
      group: "folds",
      keys: ["z M"],
      enabled: hasActiveViewport,
      run: () => {
        getTimelineVimBridge(view)?.collapseAllFolds();
        cancelDeferredFrame();
        deferredFrameRef.current = requestAnimationFrame(() => {
          deferredFrameRef.current = null;
          syncTimelineHighlight(false);
        });
      },
    },
    {
      id: "foldExpandAll",
      group: "folds",
      keys: ["z R"],
      enabled: hasActiveViewport,
      run: () => {
        getTimelineVimBridge(view)?.expandAllFolds();
        cancelDeferredFrame();
        deferredFrameRef.current = requestAnimationFrame(() => {
          deferredFrameRef.current = null;
          syncTimelineHighlight(false);
        });
      },
    },
    {
      id: "search",
      group: "jump",
      keys: ["/"],
      enabled: hasActiveViewport,
      run: () => {
        const opened = getChatVimBridge(view)?.openThreadFind() ?? false;
        if (opened) setVimMode("insert", view);
      },
    },
    {
      id: "searchNext",
      group: "jump",
      keys: [";"],
      enabled: () => hasActiveViewport() && getThreadFindVimBridge(view)?.hasMatches() === true,
      run: () => getThreadFindVimBridge(view)?.nextMatch(),
    },
    {
      id: "searchPrevious",
      group: "jump",
      keys: [","],
      enabled: () => hasActiveViewport() && getThreadFindVimBridge(view)?.hasMatches() === true,
      run: () => getThreadFindVimBridge(view)?.previousMatch(),
    },
    {
      id: "triagePeek",
      group: "panes",
      keys: ["g p"],
      enabled: () => hasActiveViewport() && getBotTriageVimBridge(view)?.isAvailable() === true,
      run: () => {
        scrollAnimatorRef.current?.cancel();
        getBotTriageVimBridge(view)?.togglePeek();
      },
    },
    {
      id: "triageNext",
      group: "panes",
      keys: ["g n"],
      enabled: () => hasActiveViewport() && getBotTriageVimBridge(view)?.isAvailable() === true,
      run: () => {
        scrollAnimatorRef.current?.cancel();
        getBotTriageVimBridge(view)?.openNext();
      },
    },
    {
      id: "cancel",
      group: "select",
      keys: ["Escape"],
      enabled: () => {
        if (!hasActiveViewport()) return false;
        const mode = runtimeStore.get().mode;
        return (
          mode === "visual" ||
          mode === "visual-line" ||
          getThreadFindVimBridge(view)?.isOpen() === true ||
          memoryRef.current.showCaret
        );
      },
      run: () => {
        const mode = runtimeStore.get().mode;
        if (mode === "visual" || mode === "visual-line") {
          memoryRef.current.showCaret = false;
          setVimMode("normal", view);
          syncTimelineHighlight(false);
          return;
        }
        const findBridge = getThreadFindVimBridge(view);
        if (findBridge?.isOpen()) {
          findBridge.close();
          return;
        }
        if (memoryRef.current.showCaret) {
          memoryRef.current.showCaret = false;
          syncTimelineHighlight(false);
        }
      },
    },
  ];

  const timelineCursorVisible = timelineActive && !triagePeekOpen;

  useVimCommands(commands, timelineCursorVisible);

  const paintOnActivate = useEffectEvent(() => {
    syncTimelineHighlight(false);
  });

  const landOnOpenedTriageItem = useEffectEvent((target: VimTriageOpenedTarget) => {
    const viewport = getActiveViewport();
    if (!viewport) return;
    scrollAnimatorRef.current?.cancel();
    cancelDeferredFrame();
    const opId = asyncOpIdRef.current;

    const tryFocusOpened = (attemptsLeft: number) => {
      deferredFrameRef.current = requestAnimationFrame(() => {
        deferredFrameRef.current = null;
        if (opId !== asyncOpIdRef.current) return;
        const blocks = discoverTimelineBlocks(viewport);
        const targetIndex =
          target.sectionId !== undefined
            ? blocks.findIndex((block) => block.triageItemId === target.sectionId)
            : blocks.findIndex((block) => block.rowId === target.rowId);
        if (targetIndex !== -1) {
          selectBlock(viewport, blocks, targetIndex, {
            column: 0,
            showCaret: false,
            scroll: false,
          });
          return;
        }
        if (attemptsLeft > 0) tryFocusOpened(attemptsLeft - 1);
      });
    };

    tryFocusOpened(6);
  });

  const landOnLastTimelineBlock = useEffectEvent(() => {
    const viewport = getActiveViewport();
    if (!viewport) return;
    scrollAnimatorRef.current?.cancel();
    cancelDeferredFrame();
    syncMemoryThreadKey();
    const blocks = discoverTimelineBlocks(viewport);
    if (blocks.length === 0) return;
    selectBlock(viewport, blocks, blocks.length - 1, {
      column: 0,
      showCaret: false,
      scroll: true,
    });
  });

  const handleTimelineClick = useEffectEvent(
    (event: MouseEvent, pointerDownPos: { readonly x: number; readonly y: number } | null) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (
        pointerDownPos !== null &&
        Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) >
          CLICK_DRAG_THRESHOLD_PX
      ) {
        return;
      }
      if (isVimOverlayOpen(doc)) return;

      const selection = view.getSelection?.() ?? doc.getSelection?.();
      if (selection && !selection.isCollapsed && selection.toString().length > 0) return;

      const target = isElementOfAnyWindow(event.target) ? event.target : null;
      if (!target) return;

      const viewport = getActiveViewport();
      if (!viewport || !viewport.contains(target)) return;
      if (target.closest(TIMELINE_INTERACTIVE_CLICK_SELECTOR)) return;

      syncMemoryThreadKey();
      const blocks = discoverTimelineBlocks(viewport);
      const clickedIndex = findTimelineBlockFromClick(blocks, target, event.clientY);
      if (clickedIndex === -1) return;

      scrollAnimatorRef.current?.cancel();
      cancelDeferredFrame();
      isEditableVimTarget(doc.activeElement)?.blur();
      const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
      if (scroller && (!doc.activeElement || !viewport.contains(doc.activeElement))) {
        scroller.focus({ preventScroll: true });
      }
      setVimModeAndPane("normal", "timeline", view);
      selectBlock(viewport, blocks, clickedIndex, {
        column: 0,
        showCaret: false,
        scroll: false,
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to owner-window timeline clicks and Bot Triage cursor handoffs while Vim mode is enabled
  useEffect(() => {
    if (!enabled) return;
    let pointerDownPos: { readonly x: number; readonly y: number } | null = null;
    const onPointerDown = (event: PointerEvent) => {
      pointerDownPos = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    };
    const onClick = (event: MouseEvent) => {
      const down = pointerDownPos;
      pointerDownPos = null;
      handleTimelineClick(event, down);
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("click", onClick);
    const unsubscribeTriageOpened = subscribeVimTriageItemOpened((target) => {
      landOnOpenedTriageItem(target);
    }, view);
    const unsubscribeTriageStepUp = subscribeVimTriageStepUp(() => {
      landOnLastTimelineBlock();
    }, view);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("click", onClick);
      unsubscribeTriageOpened();
      unsubscribeTriageStepUp();
    };
  }, [doc, enabled, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints or clears timeline cursor and CSS highlights as the timeline Vim pane activates, switches threads, deactivates, or unmounts
  useEffect(() => {
    const resolveViewport = () => {
      const bridgeViewport = getTimelineVimBridge(view)?.getViewport();
      return bridgeViewport?.isConnected
        ? bridgeViewport
        : doc.querySelector<HTMLElement>('[data-assistant-citation-viewport="true"]');
    };
    if (!timelineCursorVisible) {
      scrollAnimatorRef.current?.cancel();
      asyncOpIdRef.current += 1;
      if (deferredFrameRef.current !== null) {
        cancelAnimationFrame(deferredFrameRef.current);
        deferredFrameRef.current = null;
      }
      setVimPinnedRowIds([], view);
      clearTimelineVimHighlights(resolveViewport());
      return;
    }

    let retryFrame: number | null = null;
    let overlayCleanup: (() => void) | null = null;

    const attachOverlaySync = (viewport: HTMLElement | null) => {
      overlayCleanup?.();
      overlayCleanup = null;
      if (!viewport) return;
      const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
      let resizeFrame: number | null = null;
      const onScroll = () => {
        // Spring onFrame already syncs the overlay in lockstep within the same rAF tick.
        if (scrollAnimatorRef.current?.isAnimating(scroller)) return;
        syncTimelineOverlayPosition(viewport);
      };
      const onResize = () => {
        if (resizeFrame !== null) return;
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = null;
          syncTimelineOverlayPosition(viewport);
        });
      };
      scroller?.addEventListener("scroll", onScroll, { passive: true });
      const observedElements: Element[] = [viewport];
      if (scroller) {
        observedElements.push(scroller);
        if (scroller.firstElementChild) observedElements.push(scroller.firstElementChild);
      }
      const stopResize = observeResize(observedElements, onResize);
      const stopTotalSize = getTimelineVimBridge(view)
        ?.getListRef()
        ?.getState()
        .listen("totalSize", onResize);
      const mutationObserver =
        scroller && typeof MutationObserver !== "undefined" ? new MutationObserver(onResize) : null;
      // Structural DOM changes only; streaming text height shifts are covered by ResizeObserver and totalSize.
      mutationObserver?.observe(scroller!, {
        childList: true,
        subtree: true,
      });
      overlayCleanup = () => {
        scroller?.removeEventListener("scroll", onScroll);
        stopResize();
        stopTotalSize?.();
        mutationObserver?.disconnect();
        if (resizeFrame !== null) {
          cancelAnimationFrame(resizeFrame);
          resizeFrame = null;
        }
      };
    };

    const schedulePaint = (retriesLeft: number) => {
      if (retryFrame !== null) cancelAnimationFrame(retryFrame);
      retryFrame = requestAnimationFrame(() => {
        retryFrame = null;
        paintOnActivate();
        const viewport = resolveViewport();
        attachOverlaySync(viewport);
        if (retriesLeft > 0 && (!viewport || discoverTimelineBlocks(viewport).length === 0)) {
          schedulePaint(retriesLeft - 1);
        }
      });
    };

    schedulePaint(6);
    const unsubscribeBridge = subscribeTimelineBridgeChange(() => {
      schedulePaint(6);
    }, view);
    return () => {
      unsubscribeBridge();
      overlayCleanup?.();
      overlayCleanup = null;
      scrollAnimatorRef.current?.cancel();
      if (retryFrame !== null) cancelAnimationFrame(retryFrame);
      asyncOpIdRef.current += 1;
      if (deferredFrameRef.current !== null) {
        cancelAnimationFrame(deferredFrameRef.current);
        deferredFrameRef.current = null;
      }
      setVimPinnedRowIds([], view);
      clearTimelineVimHighlights(resolveViewport());
    };
  }, [doc, timelineCursorVisible, view]);

  return { syncTimelineHighlight, clearTimelineHighlight };
}
