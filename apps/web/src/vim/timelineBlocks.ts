import type { LegendListRef } from "@legendapp/list/react";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  captureAssistantTextRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  clampTextColumn,
  graphemeEnd,
  orderedTextPositions,
  selectedBlockCharacters,
  type VimTextPosition,
} from "./vimText";
import type { VimMode } from "./vimEngine";
import type { ScrollSpringController } from "~/lib/scrollSpring";

export type TimelineBlockKind = "text" | "code" | "fold" | "other";

export interface TimelineBlock {
  readonly key: string;
  readonly rowId: string;
  readonly rowKind: string;
  readonly messageId: string | null;
  readonly messageRole: string | null;
  readonly highlightId: string | null;
  readonly kind: TimelineBlockKind;
  /** Element that receives the visual cursor / line-selection styling. */
  readonly element: HTMLElement;
  /** Element whose visible text is navigated by character/word motions, yanked, and cited. */
  readonly textElement: HTMLElement;
  /** Enclosing assistant citation source element when this block is citable. */
  readonly citationSource: HTMLElement | null;
  /** Fold toggle button when this block represents a collapsible work/turn fold. */
  readonly toggleButton: HTMLButtonElement | null;
}

const EXCLUDED_TEXT_ANCESTOR_SELECTOR =
  'button, input, textarea, select, [role="button"], [hidden], [aria-hidden="true"], [data-thread-find-ignore], .sr-only, script, style, template, noscript, svg';

const FOLD_ROW_KINDS = new Set([
  "work-toggle",
  "work-live",
  "thinking",
  "turn-fold",
  "attempt-fold",
]);

const SKIPPED_ROW_KINDS = new Set(["assistant-meta"]);

const NAVIGABLE_BLOCK_SELECTOR =
  ".chat-markdown-codeblock, p, h1, h2, h3, h4, h5, h6, li, blockquote, tr, pre, details";

const INNER_BLOCK_SELECTOR =
  ".chat-markdown-codeblock, p, h1, h2, h3, h4, h5, h6, pre, blockquote, table";

const VIM_SELECTION_HIGHLIGHT_NAME = "t3-vim-selection";
const VIM_CARET_HIGHLIGHT_NAME = "t3-vim-caret";

function isElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element.closest('[hidden], [inert], [aria-hidden="true"], .sr-only')) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function collectVisibleTextNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current: Node | null;
  while ((current = walker.nextNode())) {
    const text = current as Text;
    if (text.data.length === 0) continue;
    const parent = text.parentElement;
    if (!parent) continue;
    if (parent.closest(EXCLUDED_TEXT_ANCESTOR_SELECTOR)) continue;
    if (view && view.getComputedStyle(parent).userSelect === "none") continue;
    nodes.push(text);
  }
  return nodes;
}

export function blockVisibleText(block: Pick<TimelineBlock, "textElement">): string {
  const nodes = collectVisibleTextNodes(block.textElement);
  return nodes.map((node) => node.data).join("");
}

function locateTextOffset(
  nodes: ReadonlyArray<Text>,
  targetOffset: number,
  preferEnd = false,
): { readonly node: Text; readonly offset: number } | null {
  if (nodes.length === 0) return null;
  let remaining = Math.max(0, targetOffset);
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!;
    const length = node.data.length;
    if (preferEnd ? remaining <= length : remaining < length) {
      return { node, offset: remaining };
    }
    remaining -= length;
  }
  const last = nodes[nodes.length - 1]!;
  return { node: last, offset: last.data.length };
}

function createTextRange(
  startElement: HTMLElement,
  startOffset: number,
  endElement: HTMLElement,
  endOffset: number,
): Range | null {
  const startNodes = collectVisibleTextNodes(startElement);
  const endNodes = endElement === startElement ? startNodes : collectVisibleTextNodes(endElement);
  if (startNodes.length === 0 || endNodes.length === 0) return null;
  const start = locateTextOffset(startNodes, startOffset, false);
  const end = locateTextOffset(endNodes, endOffset, true);
  if (!start || !end) return null;
  const range = startElement.ownerDocument.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return range.collapsed ? null : range;
  } catch {
    return null;
  }
}

function isContainerWithInnerBlocks(element: HTMLElement): boolean {
  const tag = element.tagName;
  if (tag !== "LI" && tag !== "BLOCKQUOTE" && tag !== "DETAILS") return false;
  return element.querySelector(INNER_BLOCK_SELECTOR) !== null;
}

function collectMessageBlocks(
  rowElement: HTMLElement,
  rowId: string,
  rowKind: string,
  messageId: string | null,
  messageRole: string | null,
): TimelineBlock[] {
  const citationSource =
    rowElement.querySelector<HTMLElement>("[data-assistant-citation-source]") ?? null;
  const searchRoot =
    citationSource ??
    rowElement.querySelector<HTMLElement>("[data-thread-find-text]") ??
    rowElement;

  const candidates = Array.from(searchRoot.querySelectorAll<HTMLElement>(NAVIGABLE_BLOCK_SELECTOR));
  const blocks: TimelineBlock[] = [];
  const claimedCodeBlocks = new Set<HTMLElement>();
  const sectionCounts = new Map<string, number>();
  const resolveHighlightBucket = (element: HTMLElement) => {
    const highlightId =
      element.closest<HTMLElement>("[data-bot-highlight-id]")?.dataset.botHighlightId ?? null;
    const bucket = highlightId ? `${rowId}:highlight:${highlightId}` : rowId;
    const count = sectionCounts.get(bucket) ?? 0;
    sectionCounts.set(bucket, count + 1);
    return { highlightId, key: `${bucket}:${count}` };
  };

  for (const candidate of candidates) {
    if (!isElementVisible(candidate)) continue;
    if (candidate.closest(EXCLUDED_TEXT_ANCESTOR_SELECTOR)) continue;

    const codeWrapper = candidate.closest<HTMLElement>(".chat-markdown-codeblock");
    if (codeWrapper) {
      if (claimedCodeBlocks.has(codeWrapper)) continue;
      claimedCodeBlocks.add(codeWrapper);
      const codeBody =
        codeWrapper.querySelector<HTMLElement>("pre") ??
        codeWrapper.querySelector<HTMLElement>("code") ??
        codeWrapper;
      const { highlightId, key } = resolveHighlightBucket(codeWrapper);
      blocks.push({
        key,
        rowId,
        rowKind,
        messageId,
        messageRole,
        highlightId,
        kind: "code",
        element: codeWrapper,
        textElement: codeBody,
        citationSource,
        toggleButton: null,
      });
      continue;
    }

    if (isContainerWithInnerBlocks(candidate)) continue;

    // Skip nested blocks whose ancestor (e.g. a table row or pre) was already added.
    if (blocks.some((existing) => existing.element.contains(candidate))) continue;

    const isPre = candidate.tagName === "PRE";
    const text = collectVisibleTextNodes(candidate)
      .map((node) => node.data)
      .join("")
      .trim();
    if (text.length === 0) continue;

    const { highlightId, key } = resolveHighlightBucket(candidate);
    blocks.push({
      key,
      rowId,
      rowKind,
      messageId,
      messageRole,
      highlightId,
      kind: isPre ? "code" : "text",
      element: candidate,
      textElement: candidate,
      citationSource,
      toggleButton: null,
    });
  }

  if (blocks.length === 0 && isElementVisible(searchRoot)) {
    const fallbackText = collectVisibleTextNodes(searchRoot)
      .map((node) => node.data)
      .join("")
      .trim();
    if (fallbackText.length > 0) {
      const { highlightId, key } = resolveHighlightBucket(searchRoot);
      blocks.push({
        key,
        rowId,
        rowKind,
        messageId,
        messageRole,
        highlightId,
        kind: "text",
        element: searchRoot,
        textElement: searchRoot,
        citationSource,
        toggleButton: null,
      });
    }
  }

  return blocks;
}

/**
 * Discovers all mounted navigable blocks in visual top-to-bottom order inside the timeline viewport.
 * Sorting by bounding rect top compensates for LegendList DOM item recycling.
 */
export function discoverTimelineBlocks(viewport: HTMLElement): TimelineBlock[] {
  const rowElements = Array.from(viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]"))
    .filter(isElementVisible)
    .sort((left, right) => {
      const topDelta = left.getBoundingClientRect().top - right.getBoundingClientRect().top;
      if (Math.abs(topDelta) > 0.5) return topDelta;
      return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

  const blocks: TimelineBlock[] = [];
  for (const rowElement of rowElements) {
    const rowId = rowElement.dataset.timelineRowId ?? "";
    const rowKind = rowElement.dataset.timelineRowKind ?? "";
    if (!rowId || SKIPPED_ROW_KINDS.has(rowKind)) continue;

    const messageId = rowElement.dataset.messageId ?? null;
    const messageRole = rowElement.dataset.messageRole ?? null;

    if (FOLD_ROW_KINDS.has(rowKind)) {
      const toggleButton = rowElement.querySelector<HTMLButtonElement>("button[aria-expanded]");
      const target = toggleButton ?? rowElement;
      if (!isElementVisible(target)) continue;
      blocks.push({
        key: `${rowId}:0`,
        rowId,
        rowKind,
        messageId,
        messageRole,
        highlightId: null,
        kind: "fold",
        element: target,
        textElement: target,
        citationSource: null,
        toggleButton,
      });
      continue;
    }

    if (rowKind === "message" || rowKind === "sent-message" || rowKind === "proposed-plan") {
      blocks.push(...collectMessageBlocks(rowElement, rowId, rowKind, messageId, messageRole));
      continue;
    }

    // Expanded work logs or lifecycle cards remain reachable with t/n.
    const expandableButton = rowElement.querySelector<HTMLButtonElement>("button[aria-expanded]");
    blocks.push({
      key: `${rowId}:0`,
      rowId,
      rowKind,
      messageId,
      messageRole,
      highlightId: null,
      kind: expandableButton ? "fold" : "other",
      element: rowElement,
      textElement: rowElement,
      citationSource: null,
      toggleButton: expandableButton,
    });
  }

  return blocks;
}

/**
 * Resolves the index of the timeline block corresponding to a click target and vertical pointer
 * coordinate, falling back to row-scoped and horizontal-band hit testing for padding/margin clicks.
 */
export function findTimelineBlockFromClick(
  blocks: ReadonlyArray<TimelineBlock>,
  target: Element,
  clientY?: number,
): number {
  if (blocks.length === 0) return -1;

  let directIndex = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const candidate = blocks[i]!.element;
    if (!candidate.contains(target)) continue;
    if (directIndex === -1 || blocks[directIndex]!.element.contains(candidate)) {
      directIndex = i;
    }
  }
  if (directIndex !== -1) return directIndex;
  if (clientY === undefined || !Number.isFinite(clientY)) return -1;

  const pickClosestByY = (indices: ReadonlyArray<number>, maxDistance: number): number => {
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestCenterDist = Number.POSITIVE_INFINITY;
    for (const idx of indices) {
      const rect = blocks[idx]!.element.getBoundingClientRect();
      const distance =
        clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
      if (distance > maxDistance) continue;
      const centerDist = Math.abs(clientY - (rect.top + rect.bottom) / 2);
      if (distance < bestDist || (distance === bestDist && centerDist < bestCenterDist)) {
        bestDist = distance;
        bestCenterDist = centerDist;
        bestIdx = idx;
      }
    }
    return bestIdx;
  };

  const rowEl = target.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = rowEl?.dataset.timelineRowId ?? null;
  if (rowId) {
    const rowIndices: number[] = [];
    for (let i = 0; i < blocks.length; i += 1) {
      if (blocks[i]!.rowId === rowId) rowIndices.push(i);
    }
    if (rowIndices.length > 0) {
      return pickClosestByY(rowIndices, Number.POSITIVE_INFINITY);
    }
  }

  return pickClosestByY(
    blocks.map((_, index) => index),
    8,
  );
}

const VIM_OVERLAY_LAYER_SELECTOR = '[data-vim-overlay-layer="true"]';

/** True when a scroller mutation only inserted or removed the Vim overlay layer itself. */
export function isTimelineOverlayMutation(record: MutationRecord): boolean {
  const nodes = [...record.addedNodes, ...record.removedNodes];
  return (
    nodes.length > 0 &&
    nodes.every(
      (node) =>
        node.nodeType === Node.ELEMENT_NODE &&
        (node as Element).getAttribute("data-vim-overlay-layer") === "true",
    )
  );
}

interface VimOverlayElements {
  readonly layer: HTMLDivElement;
  readonly visualBand: HTMLDivElement;
  readonly cursorBand: HTMLDivElement;
  readonly visualRail: HTMLDivElement;
  readonly gutterRail: HTMLDivElement;
}

function getOrCreateOverlayLayer(viewport: HTMLElement, host: HTMLElement): VimOverlayElements {
  const existing = viewport.querySelector<HTMLDivElement>(VIM_OVERLAY_LAYER_SELECTOR);
  if (existing?.parentElement === host) {
    const visualBand = existing.querySelector<HTMLDivElement>('[data-vim-visual-band="true"]');
    const cursorBand = existing.querySelector<HTMLDivElement>('[data-vim-cursor-band="true"]');
    const visualRail = existing.querySelector<HTMLDivElement>('[data-vim-visual-rail="true"]');
    const gutterRail = existing.querySelector<HTMLDivElement>('[data-vim-gutter-rail="true"]');
    if (visualBand && cursorBand && visualRail && gutterRail) {
      return { layer: existing, visualBand, cursorBand, visualRail, gutterRail };
    }
  }
  existing?.remove();

  const doc = viewport.ownerDocument;
  const layer = doc.createElement("div");
  layer.setAttribute("data-vim-overlay-layer", "true");
  layer.setAttribute("aria-hidden", "true");

  const visualBand = doc.createElement("div");
  visualBand.setAttribute("data-vim-visual-band", "true");

  const cursorBand = doc.createElement("div");
  cursorBand.setAttribute("data-vim-cursor-band", "true");

  const visualRail = doc.createElement("div");
  visualRail.setAttribute("data-vim-visual-rail", "true");

  const gutterRail = doc.createElement("div");
  gutterRail.setAttribute("data-vim-gutter-rail", "true");

  layer.append(visualBand, cursorBand, visualRail, gutterRail);
  host.append(layer);
  return { layer, visualBand, cursorBand, visualRail, gutterRail };
}

function setStyleIfChanged(
  style: CSSStyleDeclaration,
  prop: "display" | "left" | "top" | "width" | "height",
  value: string,
): void {
  if (style[prop] !== value) style[prop] = value;
}

function hideBox(el: HTMLDivElement): void {
  setStyleIfChanged(el.style, "display", "none");
}

function positionBox(
  el: HTMLDivElement,
  left: number,
  top: number,
  width: number,
  height: number,
  maxBottom: number,
): void {
  const roundedTop = Math.round(top);
  const fitted = Math.min(Math.round(height), Math.floor(maxBottom) - roundedTop);
  if (fitted <= 0) return hideBox(el);
  setStyleIfChanged(el.style, "display", "block");
  setStyleIfChanged(el.style, "left", `${Math.round(left)}px`);
  setStyleIfChanged(el.style, "top", `${roundedTop}px`);
  setStyleIfChanged(el.style, "width", `${Math.max(0, Math.round(width))}px`);
  setStyleIfChanged(el.style, "height", `${fitted}px`);
}

function positionRail(
  el: HTMLDivElement,
  left: number,
  top: number,
  height: number,
  maxBottom: number,
): void {
  const roundedTop = Math.round(top);
  const fitted = Math.min(Math.max(12, Math.round(height)), Math.floor(maxBottom) - roundedTop);
  if (fitted <= 0) return hideBox(el);
  setStyleIfChanged(el.style, "display", "block");
  setStyleIfChanged(el.style, "left", `${Math.round(left)}px`);
  setStyleIfChanged(el.style, "top", `${roundedTop}px`);
  setStyleIfChanged(el.style, "height", `${fitted}px`);
}

/**
 * Repositions the detached left-gutter rail and breathing surface washes to match the currently
 * marked `[data-vim-cursor]` and `[data-vim-selected]` blocks inside `viewport`.
 */
export function syncTimelineOverlayPosition(viewport: HTMLElement | null): void {
  if (!viewport || !viewport.isConnected) return;
  const cursorEl = viewport.querySelector<HTMLElement>('[data-vim-cursor="true"]');
  if (!cursorEl || !isElementVisible(cursorEl)) {
    viewport.querySelector<HTMLElement>(VIM_OVERLAY_LAYER_SELECTOR)?.remove();
    return;
  }

  const viewportRect = viewport.getBoundingClientRect();
  if (viewportRect.width <= 0 || viewportRect.height <= 0) return;

  // The layer lives inside the scrolled content so the compositor moves it with the rows; a
  // layer outside the scroller trails threaded wheel scrolling until the main thread catches up.
  const host = viewport.querySelector<HTMLElement>(".messages-timeline-scroll") ?? viewport;
  const hostRect = host.getBoundingClientRect();
  const originTop = hostRect.top + host.clientTop - host.scrollTop;
  const originLeft = hostRect.left + host.clientLeft - host.scrollLeft;
  const hostWidth = host.clientWidth;
  const overlay = getOrCreateOverlayLayer(viewport, host);
  // Bands end at the content bottom: absolute boxes in the scroller add to its scroll range, and a
  // block clipped inside a collapsed message reports its full height.
  const content = host.firstElementChild === overlay.layer ? null : host.firstElementChild;
  const contentBottom =
    host !== viewport && content instanceof HTMLElement
      ? content.offsetTop + content.offsetHeight
      : host.clientHeight;
  const cursorRect = cursorEl.getBoundingClientRect();
  const laneEl = cursorEl.closest<HTMLElement>(".chat-content-lane");
  const laneRect = laneEl?.getBoundingClientRect() ?? cursorRect;

  const isCodeBlock = cursorEl.classList.contains("chat-markdown-codeblock");
  const isFoldButton = cursorEl.tagName === "BUTTON" && cursorEl.hasAttribute("aria-expanded");
  const isUserBubble =
    cursorEl.closest<HTMLElement>('[data-message-role="user"]') !== null &&
    cursorRect.width < laneRect.width * 0.92;

  const laneLeft = laneRect.left - originLeft;
  // Stay clear of the persistent timeline minimap ticks when they occupy the outer left margin.
  let minimapClearLeft = 4;
  const minimapStrip = viewport.parentElement?.querySelector<HTMLElement>(
    '[data-testid="timeline-minimap"][data-persistent-gutter="true"] [data-minimap-strip]',
  );
  if (minimapStrip) {
    const stripRect = minimapStrip.getBoundingClientRect();
    if (stripRect.width > 0) {
      minimapClearLeft = Math.max(minimapClearLeft, stripRect.right - originLeft + 6);
    }
  }
  const preferredRailLeft = laneLeft - 12;
  const maxRailLeft = Math.max(4, laneLeft - 9);
  const railLeft = Math.min(maxRailLeft, Math.max(minimapClearLeft, preferredRailLeft));
  const bandLeft = Math.max(railLeft + 4, laneLeft - 8);
  const bandRight = Math.min(hostWidth - 4, laneLeft + laneRect.width + 8);
  const bandWidth = Math.max(0, bandRight - bandLeft);

  // Position the active cursor's detached straight vertical rail in the left gutter.
  const railTop = isCodeBlock ? cursorRect.top - originTop + 6 : cursorRect.top - originTop - 1;
  const railHeight = isCodeBlock
    ? Math.max(16, cursorRect.height - 12)
    : Math.max(14, cursorRect.height + 2);
  positionRail(overlay.gutterRail, railLeft, railTop, railHeight, contentBottom);

  // Position the continuous Visual-Line region (if any blocks are selected).
  const selectedEls = Array.from(
    viewport.querySelectorAll<HTMLElement>('[data-vim-selected="true"]'),
  ).filter(isElementVisible);

  if (selectedEls.length > 0) {
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const el of selectedEls) {
      const rect = el.getBoundingClientRect();
      if (rect.top < minTop) minTop = rect.top;
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
    }
    const selTop = minTop - originTop - 4;
    const selHeight = maxBottom - minTop + 8;
    positionBox(overlay.visualBand, bandLeft, selTop, bandWidth, selHeight, contentBottom);
    positionRail(
      overlay.visualRail,
      railLeft,
      minTop - originTop - 2,
      maxBottom - minTop + 4,
      contentBottom,
    );
  } else {
    hideBox(overlay.visualBand);
    hideBox(overlay.visualRail);
  }

  // Position the breathing neutral surface wash behind/over the active block.
  if (isCodeBlock) {
    hideBox(overlay.cursorBand);
    return;
  }

  if (selectedEls.length > 0) {
    overlay.cursorBand.setAttribute("data-vim-band-visual", "true");
  } else {
    overlay.cursorBand.removeAttribute("data-vim-band-visual");
  }

  if (isFoldButton || isUserBubble) {
    const padX = isFoldButton ? 8 : 7;
    const padY = isFoldButton ? 4 : 3;
    const boxLeft = Math.max(railLeft + 4, cursorRect.left - originLeft - padX);
    const boxRight = Math.min(hostWidth - 4, cursorRect.right - originLeft + padX);
    positionBox(
      overlay.cursorBand,
      boxLeft,
      cursorRect.top - originTop - padY,
      boxRight - boxLeft,
      cursorRect.height + padY * 2,
      contentBottom,
    );
  } else {
    const padY = cursorEl.tagName === "TR" ? 0 : 3;
    positionBox(
      overlay.cursorBand,
      bandLeft,
      cursorRect.top - originTop - padY,
      bandWidth,
      cursorRect.height + padY * 2,
      contentBottom,
    );
  }
}

export function clearTimelineVimHighlights(viewport: HTMLElement | null): void {
  if (viewport) {
    for (const node of viewport.querySelectorAll<HTMLElement>("[data-vim-cursor]")) {
      node.removeAttribute("data-vim-cursor");
    }
    for (const node of viewport.querySelectorAll<HTMLElement>("[data-vim-selected]")) {
      node.removeAttribute("data-vim-selected");
    }
    viewport.querySelector<HTMLElement>(VIM_OVERLAY_LAYER_SELECTOR)?.remove();
  }
  const ownerView =
    viewport?.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
  const registry = ownerView?.CSS?.highlights;
  if (registry) {
    registry.delete(VIM_SELECTION_HIGHLIGHT_NAME);
    registry.delete(VIM_CARET_HIGHLIGHT_NAME);
  }
}

export function paintTimelineVimHighlights(input: {
  readonly viewport: HTMLElement;
  readonly blocks: ReadonlyArray<TimelineBlock>;
  readonly mode: VimMode;
  readonly cursor: VimTextPosition | null;
  readonly anchor: VimTextPosition | null;
  readonly showCaret: boolean;
}): void {
  clearTimelineVimHighlights(input.viewport);
  const { blocks, mode, cursor, anchor, showCaret } = input;
  if (!cursor || blocks.length === 0 || mode === "insert") return;

  const blockIndex = Math.max(0, Math.min(cursor.block, blocks.length - 1));
  const activeBlock = blocks[blockIndex]!;
  activeBlock.element.setAttribute("data-vim-cursor", "true");

  if (mode === "visual-line" && anchor) {
    const [start, end] = orderedTextPositions(anchor, { block: blockIndex, column: cursor.column });
    const first = Math.max(0, Math.min(start.block, blocks.length - 1));
    const last = Math.max(0, Math.min(end.block, blocks.length - 1));
    for (let index = first; index <= last; index += 1) {
      blocks[index]!.element.setAttribute("data-vim-selected", "true");
    }
  }

  syncTimelineOverlayPosition(input.viewport);

  const ownerView =
    input.viewport.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
  const registry = ownerView?.CSS?.highlights;
  const HighlightCtor = ownerView?.Highlight;
  if (!HighlightCtor || !registry) return;

  if (mode === "visual" && anchor) {
    const [start, end] = orderedTextPositions(anchor, { block: blockIndex, column: cursor.column });
    const startBlock = blocks[Math.max(0, Math.min(start.block, blocks.length - 1))]!;
    const endBlock = blocks[Math.max(0, Math.min(end.block, blocks.length - 1))]!;
    const startText = blockVisibleText(startBlock);
    const endText = blockVisibleText(endBlock);
    const startCol = clampTextColumn(startText, start.column);
    const endCol =
      endText.length === 0 ? 0 : graphemeEnd(endText, clampTextColumn(endText, end.column));
    const range = createTextRange(startBlock.textElement, startCol, endBlock.textElement, endCol);
    if (range) {
      const selectionHighlight = new HighlightCtor(range);
      selectionHighlight.priority = 1;
      registry.set(VIM_SELECTION_HIGHLIGHT_NAME, selectionHighlight);
    }
  }

  if (showCaret || mode === "visual") {
    const text = blockVisibleText(activeBlock);
    if (text.length > 0) {
      const col = clampTextColumn(text, cursor.column);
      const caretRange = createTextRange(
        activeBlock.textElement,
        col,
        activeBlock.textElement,
        graphemeEnd(text, col),
      );
      if (caretRange) {
        const caretHighlight = new HighlightCtor(caretRange);
        caretHighlight.priority = 2;
        registry.set(VIM_CARET_HIGHLIGHT_NAME, caretHighlight);
      }
    }
  }
}

export interface TimelineVisibleBand {
  readonly scrollerTop: number;
  readonly scrollerBottom: number;
  readonly bottomInset: number;
  readonly usableHeight: number;
  readonly visibleTop: number;
  readonly visibleBottom: number;
}

/**
 * Computes the unobstructed visible band of the timeline scroller, excluding any floating composer
 * overlay at the bottom and applying comfortable Vim scrolloff margins on both edges.
 */
export function measureTimelineVisibleBand(
  viewport: HTMLElement,
  scroller: HTMLElement,
  bottomInsetOverride = 0,
): TimelineVisibleBand {
  const scrollerRect = scroller.getBoundingClientRect();
  let composerOverlap = 0;
  const composerStack =
    viewport
      .closest('[data-workspace-area="conversation"]')
      ?.parentElement?.querySelector<HTMLElement>('[data-chat-composer-stack="true"]') ??
    viewport.ownerDocument.querySelector<HTMLElement>('[data-chat-composer-stack="true"]');
  if (composerStack) {
    const composerRect = composerStack.getBoundingClientRect();
    if (
      composerRect.height > 0 &&
      composerRect.top < scrollerRect.bottom &&
      composerRect.bottom > scrollerRect.top
    ) {
      composerOverlap = Math.max(0, scrollerRect.bottom - composerRect.top);
    }
  }

  const bottomInset = Math.min(
    Math.max(0, scrollerRect.height - 120),
    Math.max(bottomInsetOverride, composerOverlap),
  );
  const usableHeight = Math.max(120, scrollerRect.height - bottomInset);
  const scrollOff = Math.min(112, Math.max(48, Math.round(usableHeight * 0.18)));
  const maxSafeMargin = Math.max(16, Math.floor((usableHeight - 40) / 2));
  const margin = Math.min(scrollOff, maxSafeMargin);
  const visibleTop = scrollerRect.top + margin;
  const visibleBottom = scrollerRect.bottom - bottomInset - margin;

  return {
    scrollerTop: scrollerRect.top,
    scrollerBottom: scrollerRect.bottom - bottomInset,
    bottomInset,
    usableHeight,
    visibleTop,
    visibleBottom: Math.max(visibleTop + 20, visibleBottom),
  };
}

export interface TimelineScrollOptions {
  readonly list?: LegendListRef | null | undefined;
  readonly bottomInset?: number | undefined;
  readonly notifyNavigate?: (() => void) | undefined;
  readonly animator?: ScrollSpringController | null | undefined;
  readonly smoothTime?: number | undefined;
}

/**
 * Scrolls the target element into the unobstructed timeline band with Vim scrolloff margins,
 * using the critically damped spring animator when provided so rapid retargets preserve velocity
 * and keep the detached Vim overlay locked 1:1 to every frame.
 */
export function scrollTimelineBlockIntoView(
  viewport: HTMLElement,
  element: HTMLElement,
  behavior: ScrollBehavior,
  options?: TimelineScrollOptions,
): void {
  const scroller = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
  if (!scroller) {
    element.scrollIntoView({ block: "nearest", behavior });
    return;
  }
  const band = measureTimelineVisibleBand(viewport, scroller, options?.bottomInset ?? 0);
  const rect = element.getBoundingClientRect();
  const animator = options?.animator ?? null;
  // Evaluate visibility relative to the in-flight spring target so direction reversals retarget cleanly.
  const effectiveScrollTop = animator?.getTargetTop(scroller) ?? scroller.scrollTop;
  const pendingDelta = effectiveScrollTop - scroller.scrollTop;
  const projectedTop = rect.top - pendingDelta;
  const projectedBottom = rect.bottom - pendingDelta;

  let targetTop: number | null = null;
  if (projectedTop < band.visibleTop) {
    targetTop = scroller.scrollTop - (band.visibleTop - rect.top);
  } else if (projectedBottom > band.visibleBottom) {
    const delta = rect.bottom - band.visibleBottom;
    // If the block is taller than the visible band, align its top rather than pushing it off-screen.
    targetTop =
      rect.height > Math.max(40, band.visibleBottom - band.visibleTop)
        ? scroller.scrollTop + (rect.top - band.visibleTop)
        : scroller.scrollTop + delta;
  }

  if (targetTop === null) return;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const clampedTop = Math.max(0, Math.min(maxScroll, targetTop));
  const animating = animator?.isAnimating(scroller) ?? false;
  if (!animating && Math.abs(clampedTop - scroller.scrollTop) < 1) return;

  options?.notifyNavigate?.();
  const list = options?.list ?? null;
  list?.cancelScroll();

  if (animator) {
    animator.scrollTo(scroller, clampedTop, {
      immediate: behavior === "auto",
      smoothTime: options?.smoothTime,
      onFrame: () => syncTimelineOverlayPosition(viewport),
    });
    return;
  }

  if (list) {
    void list.scrollToOffset({ offset: clampedTop, animated: behavior === "smooth" });
    return;
  }
  scroller.scrollTo({
    top: clampedTop,
    behavior,
  });
}

export function extractTimelineSelectedText(input: {
  readonly blocks: ReadonlyArray<TimelineBlock>;
  readonly mode: VimMode;
  readonly cursor: VimTextPosition | null;
  readonly anchor: VimTextPosition | null;
}): string {
  const { blocks, mode, cursor, anchor } = input;
  if (!cursor || blocks.length === 0) return "";
  const blockIndex = Math.max(0, Math.min(cursor.block, blocks.length - 1));

  if (mode === "visual" && anchor) {
    const blockTexts = blocks.map((block) => blockVisibleText(block));
    return selectedBlockCharacters(
      blockTexts,
      anchor,
      { block: blockIndex, column: cursor.column },
      "\n\n",
    );
  }

  if (mode === "visual-line" && anchor) {
    const [start, end] = orderedTextPositions(anchor, { block: blockIndex, column: cursor.column });
    const first = Math.max(0, Math.min(start.block, blocks.length - 1));
    const last = Math.max(0, Math.min(end.block, blocks.length - 1));
    return blocks
      .slice(first, last + 1)
      .map((block) => blockVisibleText(block).trimEnd())
      .filter((text) => text.length > 0)
      .join("\n\n");
  }

  return blockVisibleText(blocks[blockIndex]!).trimEnd();
}

export type TimelineCitationBuildResult =
  | {
      readonly ok: true;
      readonly citation: AssistantCitation;
      readonly sourceAnchor: AssistantCitationSourceAnchor;
    }
  | { readonly ok: false; readonly reason: "not-assistant" | "empty" | "too-long" };

/**
 * Builds the exact `AssistantCitation` and `AssistantCitationSourceAnchor` that `onCiteAssistantText`
 * expects, from the current Normal block or Visual / Visual-Line selection.
 */
export function buildCitationFromTimelineSelection(input: {
  readonly viewport: HTMLElement;
  readonly threadRef: ScopedThreadRef;
  readonly blocks: ReadonlyArray<TimelineBlock>;
  readonly mode: VimMode;
  readonly cursor: VimTextPosition | null;
  readonly anchor: VimTextPosition | null;
}): TimelineCitationBuildResult {
  const { viewport, threadRef, blocks, mode, cursor, anchor } = input;
  if (!cursor || blocks.length === 0) return { ok: false, reason: "empty" };

  const cursorIdx = Math.max(0, Math.min(cursor.block, blocks.length - 1));
  const cursorBlock = blocks[cursorIdx]!;

  let range: Range | null = null;
  let targetSource: HTMLElement | null = null;

  if ((mode === "visual" || mode === "visual-line") && anchor) {
    const [start, end] = orderedTextPositions(anchor, { block: cursorIdx, column: cursor.column });
    const firstIdx = Math.max(0, Math.min(start.block, blocks.length - 1));
    const lastIdx = Math.max(0, Math.min(end.block, blocks.length - 1));
    // Anchor onto the first assistant source within the selection.
    const rangeBlocks = blocks.slice(firstIdx, lastIdx + 1);
    const preferredSource =
      cursorBlock.citationSource ??
      rangeBlocks.find((candidate) => candidate.citationSource !== null)?.citationSource ??
      null;
    if (!preferredSource) return { ok: false, reason: "not-assistant" };
    targetSource = preferredSource;

    const matchingIndices: number[] = [];
    for (let i = firstIdx; i <= lastIdx; i += 1) {
      if (blocks[i]!.citationSource === preferredSource) matchingIndices.push(i);
    }
    if (matchingIndices.length === 0) return { ok: false, reason: "not-assistant" };

    const rangeStartIdx = matchingIndices[0]!;
    const rangeEndIdx = matchingIndices[matchingIndices.length - 1]!;
    const startBlock = blocks[rangeStartIdx]!;
    const endBlock = blocks[rangeEndIdx]!;
    const startText = blockVisibleText(startBlock);
    const endText = blockVisibleText(endBlock);

    if (mode === "visual") {
      const startCol = rangeStartIdx === firstIdx ? clampTextColumn(startText, start.column) : 0;
      const endCol =
        rangeEndIdx === lastIdx
          ? endText.length === 0
            ? 0
            : graphemeEnd(endText, clampTextColumn(endText, end.column))
          : endText.length;
      range = createTextRange(startBlock.textElement, startCol, endBlock.textElement, endCol);
    } else {
      range = createTextRange(startBlock.textElement, 0, endBlock.textElement, endText.length);
    }
  } else {
    if (!cursorBlock.citationSource) return { ok: false, reason: "not-assistant" };
    targetSource = cursorBlock.citationSource;
    const text = blockVisibleText(cursorBlock);
    if (text.trim().length === 0) return { ok: false, reason: "empty" };
    range = createTextRange(cursorBlock.textElement, 0, cursorBlock.textElement, text.length);
  }

  if (!range || !targetSource) return { ok: false, reason: "empty" };
  const captured = captureAssistantTextRange(viewport, range);
  const messageId = captured?.source.dataset.assistantCitationSource;
  if (!captured || !messageId) return { ok: false, reason: "empty" };

  if (captured.selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
    return { ok: false, reason: "too-long" };
  }

  return {
    ok: true,
    citation: {
      version: 1,
      ...threadRef,
      messageId: MessageId.make(messageId),
      ...captured.selector,
    },
    sourceAnchor: {
      source: captured.source,
      range: captured.range,
      viewport,
    },
  };
}
