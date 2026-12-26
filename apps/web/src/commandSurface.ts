import { isCommandPaletteOpen } from "./commandPaletteBus";

export type CommandSurface =
  | "command-palette"
  | "navigation"
  | "project-actions"
  | "thread-switcher";

const COMMAND_SURFACE_SELECTOR = "[data-command-surface]";

/** Whether the given modal command surface is open, read at event time. */
export function isCommandSurfaceOpen(surface: CommandSurface, view?: Window): boolean {
  const doc = view?.document ?? (typeof document === "undefined" ? undefined : document);
  return (
    doc !== undefined &&
    doc.querySelector(`${COMMAND_SURFACE_SELECTOR}[data-command-surface="${surface}"]`) !== null
  );
}

/**
 * Whether a modal command surface other than `except` is open. Read at event
 * time so global shortcut handlers do not subscribe to transient dialog state.
 */
export function isAnyCommandSurfaceOpen(except?: CommandSurface, view?: Window): boolean {
  if (except !== "command-palette" && isCommandPaletteOpen(view)) return true;
  const doc = view?.document ?? (typeof document === "undefined" ? undefined : document);
  if (!doc) return false;
  return [...doc.querySelectorAll<HTMLElement>(COMMAND_SURFACE_SELECTOR)].some(
    (element) => element.dataset.commandSurface !== except,
  );
}
