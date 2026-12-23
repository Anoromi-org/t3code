import type { VimKeyset } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

export type VimActiveKeyset = Exclude<VimKeyset, "off">;

export type VimCommandGroup = "move" | "jump" | "select" | "folds" | "panes" | "app";

export interface VimCommandDefinition {
  readonly id: string;
  readonly group: VimCommandGroup;
  /** Space-separated sequences such as "g g", "Ctrl+d", or "z a" (andrii-vim default). */
  readonly keys: ReadonlyArray<string>;
  readonly label?: string | Msg;
}

export const VIM_FAST_STEP_MULTIPLIER = 8;

/**
 * Only keys that differ from `andrii-vim` are overridden for standard `vim`.
 * On Linux/Windows, `Mod+d` (`Ctrl+d`) opens diff/Corkdiff and `Mod+u` (`Ctrl+u`) opens Usage,
 * so half-page scroll uses `Alt+d` / `Alt+u` (+ PageDown / PageUp) there and `Ctrl+d` / `Ctrl+u` on macOS.
 */
const VIM_PRESET_OVERRIDES: Readonly<
  Record<VimActiveKeyset, Readonly<Record<string, ReadonlyArray<string>>>>
> = {
  "andrii-vim": {},
  vim: {
    cursorDown: ["j", "ArrowDown"],
    cursorUp: ["k", "ArrowUp"],
    cursorDownFast: ["J"],
    cursorUpFast: ["K"],
    cursorRight: ["l", "ArrowRight"],
    sidebarDown: ["j", "ArrowDown"],
    sidebarUp: ["k", "ArrowUp"],
    sidebarDownFast: ["J"],
    sidebarUpFast: ["K"],
    searchNext: ["n", ";"],
    searchPrevious: ["N", ","],
  },
};

function halfPageDownKeys(isMac: boolean): ReadonlyArray<string> {
  return isMac ? ["Ctrl+d", "PageDown"] : ["Alt+d", "PageDown"];
}

function halfPageUpKeys(isMac: boolean): ReadonlyArray<string> {
  return isMac ? ["Ctrl+u", "PageUp"] : ["Alt+u", "PageUp"];
}

export function keysForVimCommand(
  command: Pick<VimCommandDefinition, "id" | "keys">,
  keyset: VimActiveKeyset,
  isMac: boolean,
): ReadonlyArray<string> {
  if (command.id === "halfPageDown") return halfPageDownKeys(isMac);
  if (command.id === "halfPageUp") return halfPageUpKeys(isMac);
  return VIM_PRESET_OVERRIDES[keyset][command.id] ?? command.keys;
}

const KEY_SYMBOLS: Readonly<Record<string, string>> = {
  ArrowDown: "↓",
  ArrowUp: "↑",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  PageDown: "PgDn",
  PageUp: "PgUp",
};

export function formatVimKeySequence(sequence: string): ReadonlyArray<string> {
  return sequence.split(" ").map((token) =>
    token.length > 1
      ? token
          .split("+")
          .map((part) => KEY_SYMBOLS[part] ?? part)
          .join("+")
      : token,
  );
}

export interface VimCheatsheetEntry {
  readonly id: string;
  readonly keys: ReadonlyArray<string>;
  readonly label: string | Msg;
}

export interface VimCheatsheetSection {
  readonly id: VimCommandGroup;
  readonly title: string | Msg;
  readonly items: ReadonlyArray<VimCheatsheetEntry>;
}

export const VIM_CHEATSHEET_SECTIONS: ReadonlyArray<VimCheatsheetSection> = [
  {
    id: "move",
    title: msg("Navigation"),
    items: [
      { id: "cursorDown", keys: ["t", "j", "ArrowDown"], label: msg("Move down") },
      { id: "cursorUp", keys: ["n", "k", "ArrowUp"], label: msg("Move up") },
      { id: "cursorDownFast", keys: ["T", "J"], label: msg("Move down fast (8x)") },
      { id: "cursorUpFast", keys: ["N", "K"], label: msg("Move up fast (8x)") },
      { id: "cursorLeft", keys: ["h", "ArrowLeft"], label: msg("Character left") },
      { id: "cursorRight", keys: ["s", "l", "ArrowRight"], label: msg("Character right") },
      { id: "wordNext", keys: ["w", "W"], label: msg("Next word") },
      { id: "wordBack", keys: ["b", "B"], label: msg("Previous word") },
      { id: "lineStart", keys: ["_", "^"], label: msg("Line start") },
      { id: "lineEnd", keys: ["-", "$"], label: msg("Line end") },
      { id: "halfPageDown", keys: ["Ctrl+d"], label: msg("Half page down") },
      { id: "halfPageUp", keys: ["Ctrl+u"], label: msg("Half page up") },
      { id: "top", keys: ["g g"], label: msg("Top of list") },
      { id: "bottom", keys: ["G"], label: msg("Bottom of list") },
    ],
  },
  {
    id: "select",
    title: msg("Selection & citing"),
    items: [
      { id: "visual", keys: ["v"], label: msg("Character visual mode") },
      { id: "visualLine", keys: ["V"], label: msg("Line / block visual mode") },
      { id: "cite", keys: ["c"], label: msg("Cite block or selection in composer") },
      { id: "yank", keys: ["y"], label: msg("Copy block or selection") },
      { id: "reply", keys: ["r"], label: msg("Reply to response") },
      { id: "insert", keys: ["i", "a"], label: msg("Focus composer (Insert mode)") },
      { id: "cancel", keys: ["Escape"], label: msg("Return to Normal mode / cancel") },
    ],
  },
  {
    id: "jump",
    title: msg("Jumps & search"),
    items: [
      { id: "turnNext", keys: ["]"], label: msg("Next assistant reply") },
      { id: "turnPrevious", keys: ["["], label: msg("Previous assistant reply") },
      { id: "highlightPrevious", keys: ["[ h"], label: msg("Older highlight") },
      { id: "highlightNext", keys: ["] h"], label: msg("Newer highlight") },
      { id: "highlightDismiss", keys: ["d h"], label: msg("Clear highlight at cursor") },
      { id: "blockNext", keys: ["}"], label: msg("Next code block or work log") },
      { id: "blockPrevious", keys: ["{"], label: msg("Previous code block or work log") },
      { id: "search", keys: ["/"], label: msg("Find in thread or sidebar") },
      { id: "searchNext", keys: [";"], label: msg("Next match") },
      { id: "searchPrevious", keys: [","], label: msg("Previous match") },
    ],
  },
  {
    id: "folds",
    title: msg("Work log folds"),
    items: [
      { id: "foldToggle", keys: ["z a"], label: msg("Toggle focused fold") },
      { id: "foldCollapse", keys: ["z c"], label: msg("Collapse focused fold") },
      { id: "foldExpand", keys: ["z o"], label: msg("Expand focused fold") },
      { id: "foldCollapseAll", keys: ["z M"], label: msg("Collapse all folds") },
      { id: "foldExpandAll", keys: ["z R"], label: msg("Expand all folds") },
    ],
  },
  {
    id: "panes",
    title: msg("Panes & app"),
    items: [
      { id: "paneNext", keys: ["Tab"], label: msg("Next pane") },
      { id: "panePrevious", keys: ["Shift+Tab"], label: msg("Previous pane") },
      { id: "gotoSidebar", keys: ["g s"], label: msg("Focus sidebar") },
      { id: "gotoTimeline", keys: ["g c"], label: msg("Focus chat timeline") },
      { id: "gotoDetails", keys: ["g d"], label: msg("Open & focus thread details") },
      { id: "commandPalette", keys: [":"], label: msg("Command palette") },
      { id: "cheatsheet", keys: ["?"], label: msg("Keyboard shortcuts") },
    ],
  },
];
