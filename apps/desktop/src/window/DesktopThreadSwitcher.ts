import type * as Electron from "electron";

export function isDesktopThreadSwitcherForwardInput(
  input: Electron.Input,
  gestureActive = false,
): boolean {
  const key = input.key.toLowerCase();
  return (
    (input.type === "keyDown" && key === "tab" && input.control && !input.meta && !input.alt) ||
    (gestureActive &&
      ((input.type === "keyUp" && (key === "control" || key === "ctrl")) ||
        (input.type === "keyDown" && key === "escape")))
  );
}
