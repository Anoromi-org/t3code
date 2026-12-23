import { isAnyCommandSurfaceOpen } from "~/commandSurface";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { isPreviewFocused } from "~/lib/previewFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { keysForVimCommand, type VimActiveKeyset, type VimCommandDefinition } from "./vimKeymap";

export type VimMode = "normal" | "visual" | "visual-line" | "insert";
export type VimPane = "timeline" | "sidebar" | "composer" | "details";

export interface VimCommand extends VimCommandDefinition {
  readonly run: (count?: number) => void;
  readonly enabled?: () => boolean;
}

export interface VimStore<T> {
  readonly get: () => T;
  readonly set: (next: T) => void;
  readonly update: (updater: (current: T) => T) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

function createVimStore<T>(initial: T): VimStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  const set = (next: T) => {
    if (Object.is(next, value)) return;
    value = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => value,
    set,
    update: (updater) => set(updater(value)),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface VimRuntimeState {
  readonly mode: VimMode;
  readonly pane: VimPane;
  readonly cheatsheetOpen: boolean;
}

const INITIAL_VIM_RUNTIME_STATE: VimRuntimeState = {
  mode: "normal",
  pane: "timeline",
  cheatsheetOpen: false,
};

interface CommandEntry {
  commands: ReadonlyArray<VimCommand>;
}

interface WindowVimState {
  readonly runtimeStore: VimStore<VimRuntimeState>;
  readonly pinnedRowIdsStore: VimStore<ReadonlyArray<string>>;
  readonly commandEntries: CommandEntry[];
  hasPendingSequence: boolean;
}

const EMPTY_PINNED_ROW_IDS: ReadonlyArray<string> = [];
const FALLBACK_WINDOW_KEY = {} as Window;
const stateByWindow = new WeakMap<Window, WindowVimState>();

function windowVimState(view?: Window): WindowVimState {
  const key = view ?? (typeof window !== "undefined" ? window : FALLBACK_WINDOW_KEY);
  const existing = stateByWindow.get(key);
  if (existing !== undefined) return existing;
  const created: WindowVimState = {
    runtimeStore: createVimStore<VimRuntimeState>(INITIAL_VIM_RUNTIME_STATE),
    pinnedRowIdsStore: createVimStore<ReadonlyArray<string>>(EMPTY_PINNED_ROW_IDS),
    commandEntries: [],
    hasPendingSequence: false,
  };
  stateByWindow.set(key, created);
  return created;
}

/** Current Vim mode, active pane, and cheatsheet visibility in `view`. */
export function getVimRuntimeStore(view?: Window): VimStore<VimRuntimeState> {
  return windowVimState(view).runtimeStore;
}

/** Row ids pinned in the virtualized timeline for an active Vim visual selection in `view`. */
export function getVimPinnedRowIdsStore(view?: Window): VimStore<ReadonlyArray<string>> {
  return windowVimState(view).pinnedRowIdsStore;
}

export function setVimPinnedRowIds(rowIds: ReadonlyArray<string>, view?: Window): void {
  const store = windowVimState(view).pinnedRowIdsStore;
  if (rowIds.length === 0) {
    if (store.get().length > 0) store.set(EMPTY_PINNED_ROW_IDS);
    return;
  }
  const current = store.get();
  if (current.length === rowIds.length && rowIds.every((id, idx) => current[idx] === id)) return;
  store.set(rowIds);
}

export function setVimMode(mode: VimMode, view?: Window): void {
  windowVimState(view).runtimeStore.update((current) =>
    current.mode === mode ? current : { ...current, mode },
  );
}

export function setVimModeAndPane(mode: VimMode, pane: VimPane, view?: Window): void {
  windowVimState(view).runtimeStore.update((current) =>
    current.mode === mode && current.pane === pane ? current : { ...current, mode, pane },
  );
}

export function setVimCheatsheetOpen(open: boolean, view?: Window): void {
  windowVimState(view).runtimeStore.update((current) =>
    current.cheatsheetOpen === open ? current : { ...current, cheatsheetOpen: open },
  );
}

export function resetVimRuntimeState(view?: Window): void {
  clearThreadComposerFocusSuppression();
  const state = windowVimState(view);
  state.pinnedRowIdsStore.set(EMPTY_PINNED_ROW_IDS);
  state.runtimeStore.set(INITIAL_VIM_RUNTIME_STATE);
}

let suppressThreadComposerFocusUntil = 0;

/**
 * Prevents automatic composer focus on the next thread entry when navigating via Vim sidebar Enter.
 */
export function suppressNextThreadComposerFocus(durationMs = 1500): void {
  suppressThreadComposerFocusUntil = Date.now() + durationMs;
}

export function clearThreadComposerFocusSuppression(): void {
  suppressThreadComposerFocusUntil = 0;
}

export function isThreadComposerFocusSuppressed(): boolean {
  return Date.now() < suppressThreadComposerFocusUntil;
}

export function registerVimCommandScope(
  commands: ReadonlyArray<VimCommand>,
  view?: Window,
): {
  readonly update: (next: ReadonlyArray<VimCommand>) => void;
  readonly dispose: () => void;
} {
  const entries = windowVimState(view).commandEntries;
  const entry: CommandEntry = { commands };
  entries.push(entry);
  return {
    update(next) {
      entry.commands = next;
    },
    dispose() {
      const index = entries.indexOf(entry);
      if (index !== -1) entries.splice(index, 1);
    },
  };
}

/** Deduplicated active commands; later-registered scopes override earlier ones by id. */
function activeVimCommands(view?: Window): ReadonlyArray<VimCommand> {
  const entries = windowVimState(view).commandEntries;
  const seen = new Set<string>();
  const resolved: VimCommand[] = [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const scope = entries[i]!;
    for (let j = scope.commands.length - 1; j >= 0; j -= 1) {
      const command = scope.commands[j]!;
      if (seen.has(command.id)) continue;
      seen.add(command.id);
      resolved.push(command);
    }
  }
  resolved.reverse();
  return resolved;
}

const MODIFIER_ONLY_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

const VIM_EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[role="textbox"]',
  '[role="combobox"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const VIM_BLOCKING_OVERLAY_SELECTOR = [
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]:not([data-state="closed"]):not([data-thread-details-panel]):not(:has([data-thread-details-panel]))',
  '[data-slot="dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="alert-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="command-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="menu-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="select-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="combobox-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="autocomplete-popup"]:is([data-open],[data-ending-style])',
  '[data-context-menu="true"]',
  "[data-app-modal]",
].join(", ");

export function keyEventToken(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey">,
): string {
  const key = event.key === " " ? "Space" : event.key;
  return (
    (event.ctrlKey ? "Ctrl+" : "") +
    (event.altKey ? "Alt+" : "") +
    (event.metaKey ? "Meta+" : "") +
    (event.shiftKey && key.length > 1 ? "Shift+" : "") +
    key
  );
}

export function isEditableVimTarget(target: EventTarget | null): HTMLElement | null {
  if (!isElementOfAnyWindow(target)) return null;
  return target.closest<HTMLElement>(VIM_EDITABLE_SELECTOR);
}

function eventTargetElement(event: KeyboardEvent): Element | null {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const first = path[0] ?? event.target;
  return isElementOfAnyWindow(first) ? first : null;
}

export function isVimOverlayOpen(doc: Document = document): boolean {
  const view = doc.defaultView ?? undefined;
  if (isAnyCommandSurfaceOpen(undefined, view)) return true;
  if (windowVimState(view).runtimeStore.get().cheatsheetOpen) return true;
  const overlays = doc.querySelectorAll<HTMLElement>(VIM_BLOCKING_OVERLAY_SELECTOR);
  for (const overlay of overlays) {
    if (overlay.closest("[hidden], [inert], [data-closed]")) continue;
    // Ignore detached or display:none overlays (such as kept-mounted closed Base UI popups).
    const style = doc.defaultView?.getComputedStyle(overlay);
    if (style && (style.display === "none" || style.visibility === "hidden")) continue;
    return true;
  }
  return false;
}

/**
 * True when Vim owns the current Escape press (dismissing a pending sequence, visual selection,
 * caret, find bar, peek list, details pane, or editable focus) so `thread.stop` yields regardless
 * of window listener registration order.
 */
export function hasVimEscapeHandler(view?: Window, target?: EventTarget | null): boolean {
  const doc = view?.document ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc) return false;
  if (
    (typeof HTMLElement !== "undefined" && (isTerminalFocused(doc) || isPreviewFocused(doc))) ||
    isVimOverlayOpen(doc)
  ) {
    return false;
  }
  const state = windowVimState(view);
  if (state.hasPendingSequence) return true;
  const activeElement = isElementOfAnyWindow(target ?? null)
    ? (target as Element)
    : doc.activeElement;
  if (activeElement?.closest("[data-keybinding-capture], [data-side-chat-pane]")) return false;
  if (isEditableVimTarget(activeElement) !== null) return true;
  const commands = activeVimCommands(view);
  return commands.some(
    (command) => (command.enabled?.() ?? true) && command.keys.includes("Escape"),
  );
}

export interface VimKeyEngineOptions {
  readonly getKeyset: () => VimActiveKeyset | "off";
  readonly isMac: () => boolean;
  readonly getCommands?: () => ReadonlyArray<VimCommand>;
  readonly sequenceTimeoutMs?: number;
  readonly onPendingKeysChange?: (pending: string) => void;
  readonly onEscapeEditable?: (editable: HTMLElement, event: KeyboardEvent) => boolean;
  readonly doc?: Document;
}

export interface VimKeyEngineController {
  readonly handleKeyDown: (event: KeyboardEvent) => boolean;
  readonly reset: () => void;
}

export function createVimKeyEngine(options: VimKeyEngineOptions): VimKeyEngineController {
  let sequence: string[] = [];
  let count = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingExact: { readonly command: VimCommand; readonly times: number | undefined } | null =
    null;
  const timeoutMs = options.sequenceTimeoutMs ?? 1500;
  const ambiguousTimeoutMs = Math.min(timeoutMs, 300);
  const ownerView = options.doc?.defaultView ?? undefined;
  const setPending = (pending: string) => {
    windowVimState(ownerView).hasPendingSequence = pending.length > 0;
    options.onPendingKeysChange?.(pending);
  };
  const readCommands = options.getCommands ?? (() => activeVimCommands(ownerView));

  const reset = () => {
    sequence = [];
    count = "";
    pendingExact = null;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    setPending("");
  };

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    const keyset = options.getKeyset();
    if (keyset === "off") return false;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
    if (MODIFIER_ONLY_KEYS.has(event.key)) return false;

    const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
    const element = eventTargetElement(event);
    if (element?.closest("[data-keybinding-capture]")) {
      reset();
      return false;
    }

    const editable = isEditableVimTarget(element);
    if (editable) {
      reset();
      if (
        event.key !== "Escape" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return false;
      }
      if (
        doc !== undefined &&
        ((typeof HTMLElement !== "undefined" &&
          (isTerminalFocused(doc) || isPreviewFocused(doc))) ||
          isVimOverlayOpen(doc))
      ) {
        return false;
      }
      return options.onEscapeEditable?.(editable, event) ?? false;
    }

    if (
      doc !== undefined &&
      ((typeof HTMLElement !== "undefined" && (isTerminalFocused(doc) || isPreviewFocused(doc))) ||
        isVimOverlayOpen(doc))
    ) {
      reset();
      return false;
    }

    const pressed = keyEventToken(event);

    // Pressing Escape while typing a count or multi-key prefix cancels the pending sequence first.
    if (pressed === "Escape" && (sequence.length > 0 || count.length > 0)) {
      event.preventDefault();
      event.stopPropagation();
      reset();
      return true;
    }

    if (
      (pressed === "Enter" || pressed === "Space") &&
      element?.closest("button, a, summary") &&
      !element.closest("[data-sidebar-row]")
    ) {
      return false;
    }

    const isMac = options.isMac();
    const commands = [...readCommands()].reverse().filter((command) => command.enabled?.() ?? true);

    // Numeric count prefix (e.g. 3t, 12n). Ignore leading "0" unless a count is already started.
    if (
      sequence.length === 0 &&
      /^[0-9]$/.test(pressed) &&
      (count.length > 0 || pressed !== "0") &&
      !commands.some((command) => keysForVimCommand(command, keyset, isMac).includes(pressed))
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (count.length < 4) {
        count += pressed;
        setPending(count);
      }
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(reset, timeoutMs);
      return true;
    }

    const typed = sequence.length > 0 ? `${sequence.join(" ")} ${pressed}` : pressed;
    const exact = commands.find((command) =>
      keysForVimCommand(command, keyset, isMac).includes(typed),
    );
    const prefix = `${typed} `;
    const hasLongerPrefix = commands.some((command) =>
      keysForVimCommand(command, keyset, isMac).some((keys) => keys.startsWith(prefix)),
    );
    if (exact && !hasLongerPrefix) {
      event.preventDefault();
      event.stopPropagation();
      const times = count.length > 0 ? Number(count) : undefined;
      reset();
      exact.run(times);
      return true;
    }

    if (hasLongerPrefix) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) {
        if (exact) {
          const times = count.length > 0 ? Number(count) : undefined;
          reset();
          exact.run(times);
        }
        return true;
      }
      const times = count.length > 0 ? Number(count) : undefined;
      sequence.push(pressed);
      pendingExact = exact ? { command: exact, times } : null;
      setPending(`${count}${typed}`);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(
        () => {
          const deferred = pendingExact;
          reset();
          deferred?.command.run(deferred.times);
        },
        exact ? ambiguousTimeoutMs : timeoutMs,
      );
      return true;
    }

    if (pendingExact !== null) {
      const deferred = pendingExact;
      reset();
      deferred.command.run(deferred.times);
      return handleKeyDown(event);
    }

    if (sequence.length > 0 || count.length > 0) {
      reset();
      // Let modified system/app shortcuts (e.g. Ctrl+C, Cmd+R) through after cancelling the prefix.
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    return false;
  };

  return { handleKeyDown, reset };
}
