import { isCommandPalettePopupMounted } from "./commandPaletteStore";

export type CommandSurface =
  | "command-palette"
  | "navigation"
  | "project-actions"
  | "thread-switcher";

const COMMAND_SURFACE_SELECTOR = "[data-command-surface]";

/**
 * Whether a modal command surface other than `except` is open. Read at event
 * time so global shortcut handlers do not subscribe to transient dialog state.
 */
export function isAnyCommandSurfaceOpen(except?: CommandSurface, view?: Window): boolean {
  const isMainWindow = view === undefined || view === window;
  if (isMainWindow && except !== "command-palette" && isCommandPalettePopupMounted()) return true;
  const doc = view?.document ?? (typeof document === "undefined" ? undefined : document);
  if (!doc) return false;
  return [...doc.querySelectorAll<HTMLElement>(COMMAND_SURFACE_SELECTOR)].some(
    (element) => element.dataset.commandSurface !== except,
  );
}
