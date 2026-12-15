import type * as Electron from "electron";

function normalizedCode(input: Electron.Input): string {
  return (input.code ?? "").toLowerCase();
}

export function isDesktopThreadSwitcherModifierInput(input: Electron.Input): boolean {
  const key = input.key.toLowerCase();
  const code = normalizedCode(input);
  return (
    key === "control" ||
    key === "ctrl" ||
    code === "controlleft" ||
    code === "controlright" ||
    key === "shift" ||
    code === "shiftleft" ||
    code === "shiftright"
  );
}

function isControlModifierKey(input: Electron.Input): boolean {
  const key = input.key.toLowerCase();
  const code = normalizedCode(input);
  return key === "control" || key === "ctrl" || code === "controlleft" || code === "controlright";
}

function isThreadSwitcherAdvanceTab(input: Electron.Input): boolean {
  const key = input.key.toLowerCase();
  return (
    input.type === "keyDown" &&
    (key === "tab" || key === "iso_left_tab") &&
    input.control &&
    !input.meta &&
    !input.alt
  );
}

function isControlReleaseInput(input: Electron.Input): boolean {
  if (input.type !== "keyUp") return false;
  if (isControlModifierKey(input)) return true;
  // On Linux/Wayland/XKB remaps (e.g. ctrl:nocaps) or when Control keyUp is dropped before
  // Tab/Shift release, keyUp arrives with control=false. Ignore arrow key releases so users
  // can step with arrows and confirm with Enter if the dialog remained open without Control.
  const key = input.key.toLowerCase();
  return !input.control && key !== "arrowup" && key !== "arrowdown";
}

export function isDesktopThreadSwitcherForwardInput(
  input: Electron.Input,
  gestureActive = false,
): boolean {
  if (isThreadSwitcherAdvanceTab(input)) return true;
  if (!gestureActive) return false;
  if (isControlReleaseInput(input)) return true;
  if (input.type !== "keyDown") return false;
  const key = input.key.toLowerCase();
  return (
    key === "escape" ||
    (key === "enter" && !input.meta && !input.alt) ||
    ((key === "arrowdown" || key === "arrowup") && !input.meta && !input.alt)
  );
}

export function keepsDesktopThreadSwitcherGestureActive(input: Electron.Input): boolean {
  if (isThreadSwitcherAdvanceTab(input)) return true;
  if (input.type !== "keyDown") return false;
  const key = input.key.toLowerCase();
  return (key === "arrowdown" || key === "arrowup") && !input.meta && !input.alt;
}

function toForwardKeyCode(input: Electron.Input): string {
  if (isThreadSwitcherAdvanceTab(input)) return "Tab";
  switch (input.key.toLowerCase()) {
    case "arrowup":
      return "Up";
    case "arrowdown":
      return "Down";
    case "enter":
      return "Enter";
    case "escape":
      return "Escape";
    default:
      return input.key;
  }
}

export function toDesktopThreadSwitcherForwardInputEvent(
  input: Electron.Input,
): Electron.KeyboardInputEvent {
  if (isControlReleaseInput(input)) {
    return {
      type: "keyUp",
      keyCode: "Control",
      modifiers: [],
    };
  }
  return {
    type: input.type === "keyUp" ? "keyUp" : "keyDown",
    keyCode: toForwardKeyCode(input),
    modifiers: [
      ...(input.meta ? (["meta"] as const) : []),
      ...(input.shift ? (["shift"] as const) : []),
      ...(input.control ? (["control"] as const) : []),
      ...(input.alt ? (["alt"] as const) : []),
    ],
  };
}
