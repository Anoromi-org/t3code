import { useEffect } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useClientSettings } from "~/hooks/useSettings";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import {
  getChatVimBridge,
  getSidebarVimBridge,
  getThreadFindVimBridge,
  getTimelineVimBridge,
} from "./vimActionsBridge";
import {
  clearThreadComposerFocusSuppression,
  createVimKeyEngine,
  getVimRuntimeStore,
  isEditableVimTarget,
  resetVimRuntimeState,
  setVimCheatsheetOpen,
  setVimMode,
  setVimModeAndPane,
  type VimCommand,
  type VimPane,
} from "./vimEngine";
import { useVimCommands } from "./useVimCommands";
import { useVimSidebarController } from "./useVimSidebarController";
import { useVimTimelineController } from "./useVimTimelineController";
import { VimCheatsheetDialog } from "./VimCheatsheetDialog";
import { findAppSidebarElement } from "./sidebarNavigation";
import type { VimActiveKeyset } from "./vimKeymap";

function focusTimelineScroller(doc: Document): void {
  const scroller =
    doc.querySelector<HTMLElement>(
      '[data-workspace-area="conversation"] [data-workspace-focus-default]',
    ) ??
    doc.querySelector<HTMLElement>(".messages-timeline-scroll") ??
    doc.querySelector<HTMLElement>('[data-workspace-area="conversation"]');
  scroller?.focus({ preventScroll: true });
}

function focusDetailsArea(doc: Document): boolean {
  const details = doc.querySelector<HTMLElement>('[data-workspace-area="details"]');
  if (!details) return false;
  details.focus({ preventScroll: true });
  return true;
}

function focusSidebarContainer(doc: Document): void {
  const sidebar = findAppSidebarElement(doc);
  sidebar?.focus({ preventScroll: true });
}

function isDetailsPaneVisible(doc: Document): boolean {
  const details = doc.querySelector<HTMLElement>('[data-workspace-area="details"]');
  if (!details || !details.isConnected) return false;
  const rect = details.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function derivePaneFromElement(element: Element | null, fallback: VimPane): VimPane {
  if (!element) return fallback;
  if (element.closest("[data-bot-triage-edge]")) return "timeline";
  if (element.closest('[data-workspace-area="composer"]')) return "composer";
  if (element.closest("[data-app-sidebar]")) return "sidebar";
  if (element.closest('[data-workspace-area="details"]')) return "details";
  if (element.closest('[data-workspace-area="conversation"]')) return "timeline";
  return fallback;
}

export function VimModeHost() {
  const vimKeyset = useClientSettings((settings) => settings.vimKeyset);
  if (vimKeyset === "off") return null;
  return <ActiveVimModeHost keyset={vimKeyset} />;
}

function ActiveVimModeHost({ keyset }: { readonly keyset: VimActiveKeyset }) {
  const view = useOwnerWindow();
  const doc = view.document;
  const runtimeStore = getVimRuntimeStore(view);

  const enterTimeline = () => {
    const activeEditable = isEditableVimTarget(doc.activeElement);
    activeEditable?.blur();
    setVimModeAndPane("normal", "timeline", view);
    focusTimelineScroller(doc);
    view.requestAnimationFrame(() => syncTimelineHighlight(false));
  };

  const { syncTimelineHighlight, clearTimelineHighlight } = useVimTimelineController(true);
  const { focusSidebarList, clearSidebarHighlight } = useVimSidebarController(true, enterTimeline);

  const enterSidebar = () => {
    if (findAppSidebarElement(doc) === null && getSidebarVimBridge(view) === null) return;
    clearTimelineHighlight();
    getSidebarVimBridge(view)?.ensureOpen();
    setVimModeAndPane("normal", "sidebar", view);
    view.requestAnimationFrame(() => {
      focusSidebarContainer(doc);
      focusSidebarList();
    });
  };

  const enterDetails = () => {
    clearTimelineHighlight();
    clearSidebarHighlight();
    getChatVimBridge(view)?.openDetails();
    setVimModeAndPane("normal", "details", view);
    view.requestAnimationFrame(() => {
      focusDetailsArea(doc);
    });
  };

  const hasTimelineSurface = () =>
    getTimelineVimBridge(view) !== null ||
    doc.querySelector('[data-assistant-citation-viewport="true"]') !== null;

  const availablePanes = (): VimPane[] => {
    const panes: VimPane[] = [];
    if (findAppSidebarElement(doc) !== null) panes.push("sidebar");
    if (hasTimelineSurface()) panes.push("timeline");
    if (isDetailsPaneVisible(doc)) panes.push("details");
    return panes;
  };

  const cyclePane = (direction: 1 | -1) => {
    const panes = availablePanes();
    if (panes.length <= 1) return;

    const current = runtimeStore.get().pane;
    const currentIndex = panes.indexOf(current);
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : panes.length - 1
        : (currentIndex + direction + panes.length) % panes.length;
    const nextPane = panes[nextIndex]!;
    if (nextPane === "sidebar") enterSidebar();
    else if (nextPane === "details") enterDetails();
    else enterTimeline();
  };

  const canCyclePanes = () => hasTimelineSurface() && availablePanes().length > 1;

  const globalCommands: ReadonlyArray<VimCommand> = [
    {
      id: "gotoSidebar",
      group: "panes",
      keys: ["g s"],
      enabled: () => findAppSidebarElement(doc) !== null || getSidebarVimBridge(view) !== null,
      run: enterSidebar,
    },
    {
      id: "gotoTimeline",
      group: "panes",
      keys: ["g c"],
      enabled: hasTimelineSurface,
      run: () => {
        clearSidebarHighlight();
        enterTimeline();
      },
    },
    {
      id: "gotoDetails",
      group: "panes",
      keys: ["g d"],
      enabled: () => getChatVimBridge(view) !== null,
      run: enterDetails,
    },
    {
      id: "paneNext",
      group: "panes",
      keys: ["Tab"],
      enabled: canCyclePanes,
      run: () => cyclePane(1),
    },
    {
      id: "panePrevious",
      group: "panes",
      keys: ["Shift+Tab"],
      enabled: canCyclePanes,
      run: () => cyclePane(-1),
    },
    {
      id: "insert",
      group: "select",
      keys: ["i", "a"],
      enabled: () => getChatVimBridge(view) !== null,
      run: () => {
        clearThreadComposerFocusSuppression();
        clearTimelineHighlight();
        clearSidebarHighlight();
        getChatVimBridge(view)?.focusComposer();
        setVimModeAndPane("insert", "composer", view);
      },
    },
    {
      id: "commandPalette",
      group: "app",
      keys: [":"],
      run: () => {
        if (view !== window) {
          void window.desktopBridge?.revealWindow().catch(() => undefined);
        }
        openCommandPalette();
      },
    },
    {
      id: "cheatsheet",
      group: "app",
      keys: ["?"],
      run: () => {
        setVimCheatsheetOpen(!runtimeStore.get().cheatsheetOpen, view);
      },
    },
    {
      id: "cancelDetails",
      group: "panes",
      keys: ["Escape"],
      enabled: () => runtimeStore.get().pane === "details",
      run: () => {
        enterTimeline();
      },
    },
  ];

  useVimCommands(globalCommands, true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs owner-window Vim keydown, blur, and focusin listeners while Vim mode is enabled
  useEffect(() => {
    const engine = createVimKeyEngine({
      doc,
      getKeyset: () => keyset,
      isMac: () => isMacPlatform(navigator.platform),
      onEscapeEditable: (editable, event) => {
        if (editable.closest("[data-side-chat-pane]")) {
          return false;
        }
        if (editable.closest("[data-thread-find-bar]")) {
          event.preventDefault();
          event.stopPropagation();
          const inputValue =
            "value" in editable && typeof editable.value === "string" ? editable.value.trim() : "";
          editable.blur();
          if (inputValue.length === 0) {
            getThreadFindVimBridge(view)?.close();
          }
          setVimModeAndPane("normal", "timeline", view);
          focusTimelineScroller(doc);
          return true;
        }
        if (editable.closest("[data-app-sidebar]")) {
          event.preventDefault();
          event.stopPropagation();
          editable.blur();
          setVimModeAndPane("normal", "sidebar", view);
          focusSidebarContainer(doc);
          return true;
        }
        if (editable.closest('[data-testid="composer-editor"]')) {
          event.preventDefault();
          event.stopPropagation();
          editable.blur();
          setVimModeAndPane("normal", "timeline", view);
          focusTimelineScroller(doc);
          return true;
        }
        event.preventDefault();
        editable.blur();
        setVimMode("normal", view);
        return true;
      },
    });

    const syncFromActiveElement = (target: EventTarget | null) => {
      const element = isElementOfAnyWindow(target) ? target : doc.activeElement;
      const editable = isEditableVimTarget(element);
      const current = getVimRuntimeStore(view).get();
      if (editable) {
        const nextPane = derivePaneFromElement(editable, current.pane);
        setVimModeAndPane("insert", nextPane, view);
        return;
      }
      const nextPane = derivePaneFromElement(element, current.pane);
      if (current.mode === "insert") {
        setVimModeAndPane("normal", nextPane === "composer" ? "timeline" : nextPane, view);
      } else if (nextPane !== "composer" && nextPane !== current.pane) {
        setVimModeAndPane("normal", nextPane, view);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      engine.handleKeyDown(event);
    };
    const onBlur = () => {
      engine.reset();
    };
    const onFocusIn = (event: FocusEvent) => {
      syncFromActiveElement(event.target);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget !== null) return;
      queueMicrotask(() => {
        syncFromActiveElement(doc.activeElement);
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isEditableVimTarget(event.target)) {
        clearThreadComposerFocusSuppression();
      }
    };

    syncFromActiveElement(doc.activeElement);
    view.addEventListener("keydown", onKeyDown);
    view.addEventListener("blur", onBlur);
    doc.addEventListener("focusin", onFocusIn, true);
    doc.addEventListener("focusout", onFocusOut, true);
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      view.removeEventListener("keydown", onKeyDown);
      view.removeEventListener("blur", onBlur);
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("focusout", onFocusOut, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      engine.reset();
      resetVimRuntimeState(view);
    };
  }, [doc, keyset, view]);

  return <VimCheatsheetDialog keyset={keyset} />;
}
