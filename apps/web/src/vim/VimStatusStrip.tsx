import { useGT } from "gt-react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import {
  getVimPendingKeysStore,
  getVimRuntimeStore,
  getVimTriagePeekOpenStore,
  setVimCheatsheetOpen,
  type VimMode,
  type VimPane,
} from "./vimEngine";
import { useVimStore } from "./useVimCommands";
import type { VimActiveKeyset } from "./vimKeymap";

const MODE_LABELS: Readonly<Record<VimMode, string>> = {
  normal: "NORMAL",
  visual: "VISUAL",
  "visual-line": "V-LINE",
  insert: "INSERT",
};

const MODE_BADGE_CLASSES: Readonly<Record<VimMode, string>> = {
  normal: "bg-foreground/10 text-foreground",
  visual: "bg-primary/15 text-(--vim-rail-color)",
  "visual-line": "bg-primary/15 text-(--vim-rail-color)",
  insert: "bg-muted/80 text-muted-foreground",
};

function paneLabel(pane: VimPane, gt: ReturnType<typeof useGT>): string {
  switch (pane) {
    case "sidebar":
      return gt({ context: "vim status bar active pane" })`sidebar`;
    case "composer":
      return gt({ context: "vim status bar active pane" })`composer`;
    case "details":
      return gt({ context: "vim status bar active pane" })`details`;
    case "timeline":
      return gt({ context: "vim status bar active pane" })`timeline`;
  }
}

export function VimStatusStrip({ keyset }: { readonly keyset: VimActiveKeyset }) {
  const gt = useGT();
  const view = useOwnerWindow();
  const runtime = useVimStore(getVimRuntimeStore(view));
  const pending = useVimStore(getVimPendingKeysStore(view));
  const triagePeekOpen = useVimStore(getVimTriagePeekOpenStore(view));

  const moveHint = keyset === "andrii-vim" ? "t/n" : "j/k";
  const hints =
    triagePeekOpen && runtime.mode !== "insert"
      ? gt`${{ move: moveHint }} preview · Enter open · Esc close`
      : runtime.mode === "insert"
        ? gt`Esc normal`
        : runtime.mode === "visual" || runtime.mode === "visual-line"
          ? gt`c cite · y yank · Esc cancel`
          : runtime.pane === "sidebar"
            ? gt`${{ move: moveHint }} move · Enter open · / search · g c chat · ? keys`
            : runtime.pane === "details"
              ? gt`g c chat · g s sidebar · Tab pane · ? keys`
              : gt`c cite · y yank · v/V select · i insert · ? keys`;

  return (
    <div
      role="status"
      aria-live="off"
      data-vim-status-strip
      data-vim-mode={runtime.mode}
      data-vim-pane={runtime.pane}
      className="fixed inset-x-0 bottom-0 z-40 flex h-6 select-none items-center justify-between gap-3 border-t border-border/80 bg-background px-3 text-2xs text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "inline-flex h-4 items-center rounded-sm px-1.5 font-mono text-3xs font-semibold tracking-wide",
            MODE_BADGE_CLASSES[runtime.mode],
          )}
        >
          {MODE_LABELS[runtime.mode]}
        </span>
        <span className="truncate font-mono text-2xs text-muted-foreground/90">
          {paneLabel(runtime.pane, gt)}
        </span>
        {pending ? (
          <span
            data-vim-pending-keys
            className="font-mono text-2xs font-medium text-foreground tabular-nums"
          >
            {pending}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <span className="hidden truncate sm:inline">{hints}</span>
        <button
          type="button"
          onClick={() => setVimCheatsheetOpen(true, view)}
          aria-label={gt`Show Vim keyboard shortcuts`}
          className="cursor-pointer rounded-sm px-1 py-0.5 font-mono text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {keyset}
        </button>
      </div>
    </div>
  );
}
