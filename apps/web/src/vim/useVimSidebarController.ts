import { useEffect, useRef } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  clearSidebarVimCursor,
  discoverSidebarRows,
  focusSidebarSearchInput,
  paintSidebarVimCursor,
} from "./sidebarNavigation";
import { VIM_FAST_STEP_MULTIPLIER } from "./vimKeymap";
import {
  getVimRuntimeStore,
  setVimMode,
  setVimModeAndPane,
  suppressNextThreadComposerFocus,
  type VimCommand,
} from "./vimEngine";
import { useVimCommands, useVimStore } from "./useVimCommands";

export function useVimSidebarController(
  enabled: boolean,
  onEnterTimeline: () => void,
): {
  readonly focusSidebarList: () => void;
  readonly clearSidebarHighlight: () => void;
} {
  const view = useOwnerWindow();
  const doc = view.document;
  const runtime = useVimStore(getVimRuntimeStore(view));
  const selectedKeyRef = useRef<string | null>(null);
  const selectedIndexRef = useRef<number>(0);

  const clearSidebarHighlight = () => {
    clearSidebarVimCursor(doc);
  };

  const resolveIndex = (rows: ReturnType<typeof discoverSidebarRows>) => {
    if (rows.length === 0) return -1;
    if (selectedKeyRef.current !== null) {
      const byKey = rows.findIndex((row) => row.key === selectedKeyRef.current);
      if (byKey !== -1) return byKey;
    }
    const currentIdx = rows.findIndex((row) => row.isCurrent);
    if (currentIdx !== -1) return currentIdx;
    return Math.max(0, Math.min(selectedIndexRef.current, rows.length - 1));
  };

  const focusSidebarList = () => {
    const rows = discoverSidebarRows(doc);
    if (rows.length === 0) {
      clearSidebarVimCursor(doc);
      return;
    }
    const idx = resolveIndex(rows);
    const row = rows[idx]!;
    selectedKeyRef.current = row.key;
    selectedIndexRef.current = idx;
    paintSidebarVimCursor(row, doc, true);
  };

  const moveSidebar = (delta: number) => {
    const rows = discoverSidebarRows(doc);
    if (rows.length === 0) return;
    const current = resolveIndex(rows);
    const next = Math.max(0, Math.min(current + delta, rows.length - 1));
    const row = rows[next]!;
    selectedKeyRef.current = row.key;
    selectedIndexRef.current = next;
    paintSidebarVimCursor(row, doc, true);
  };

  const jumpSidebarEdge = (edge: "top" | "bottom") => {
    const rows = discoverSidebarRows(doc);
    if (rows.length === 0) return;
    const next = edge === "top" ? 0 : rows.length - 1;
    const row = rows[next]!;
    selectedKeyRef.current = row.key;
    selectedIndexRef.current = next;
    paintSidebarVimCursor(row, doc, true);
  };

  const openSelectedRow = () => {
    const rows = discoverSidebarRows(doc);
    if (rows.length === 0) return;
    const idx = resolveIndex(rows);
    const row = rows[idx];
    if (!row) return;
    if (row.isThread) {
      suppressNextThreadComposerFocus();
    }
    row.element.click();
    if (row.isThread) {
      clearSidebarVimCursor(doc);
      onEnterTimeline();
    } else {
      view.requestAnimationFrame(() => focusSidebarList());
    }
  };

  const sidebarActive = enabled && runtime.pane === "sidebar" && runtime.mode === "normal";

  const commands: ReadonlyArray<VimCommand> = [
    {
      id: "sidebarDown",
      group: "move",
      keys: ["t", "j", "ArrowDown"],
      run: (times) => moveSidebar(times ?? 1),
    },
    {
      id: "sidebarUp",
      group: "move",
      keys: ["n", "k", "ArrowUp"],
      run: (times) => moveSidebar(-(times ?? 1)),
    },
    {
      id: "sidebarDownFast",
      group: "move",
      keys: ["T", "J"],
      run: (times) => moveSidebar(VIM_FAST_STEP_MULTIPLIER * (times ?? 1)),
    },
    {
      id: "sidebarUpFast",
      group: "move",
      keys: ["N", "K"],
      run: (times) => moveSidebar(-VIM_FAST_STEP_MULTIPLIER * (times ?? 1)),
    },
    {
      id: "top",
      group: "move",
      keys: ["g g"],
      run: () => jumpSidebarEdge("top"),
    },
    {
      id: "bottom",
      group: "move",
      keys: ["G"],
      run: () => jumpSidebarEdge("bottom"),
    },
    {
      id: "sidebarOpen",
      group: "panes",
      keys: ["Enter"],
      run: openSelectedRow,
    },
    {
      id: "sidebarSearch",
      group: "jump",
      keys: ["/"],
      run: () => {
        if (focusSidebarSearchInput(doc)) {
          setVimMode("insert", view);
        }
      },
    },
    {
      id: "cancel",
      group: "select",
      keys: ["Escape"],
      run: () => {
        clearSidebarVimCursor(doc);
        setVimModeAndPane("normal", "timeline", view);
        onEnterTimeline();
      },
    },
  ];

  useVimCommands(commands, sidebarActive);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes sidebar DOM cursor attribute with active sidebar Vim pane
  useEffect(() => {
    if (!sidebarActive) {
      clearSidebarVimCursor(doc);
      return;
    }
    const rows = discoverSidebarRows(doc);
    if (rows.length === 0) return;
    const idx =
      selectedKeyRef.current !== null
        ? rows.findIndex((row) => row.key === selectedKeyRef.current)
        : -1;
    const resolved =
      idx !== -1
        ? idx
        : Math.max(
            0,
            rows.findIndex((row) => row.isCurrent),
          );
    const row = rows[resolved];
    if (row) {
      selectedKeyRef.current = row.key;
      selectedIndexRef.current = resolved;
      paintSidebarVimCursor(row, doc, false);
    }
    return () => {
      clearSidebarVimCursor(doc);
    };
  }, [doc, sidebarActive]);

  return { focusSidebarList, clearSidebarHighlight };
}
