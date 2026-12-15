import type * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

import {
  isDesktopThreadSwitcherForwardInput,
  keepsDesktopThreadSwitcherGestureActive,
  toDesktopThreadSwitcherForwardInputEvent,
} from "./DesktopThreadSwitcher.ts";

function input(overrides: Partial<Electron.Input>): Electron.Input {
  return {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    isAutoRepeat: false,
    isComposing: false,
    shift: false,
    control: true,
    alt: false,
    meta: false,
    location: 0,
    modifiers: [],
    ...overrides,
  };
}

describe("isDesktopThreadSwitcherForwardInput", () => {
  it("forwards Ctrl+Tab, ISO_Left_Tab, active gesture controls, and Control releases from focused previews", () => {
    expect(isDesktopThreadSwitcherForwardInput(input({}))).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "ISO_Left_Tab", shift: true }))).toBe(
      true,
    );
    expect(
      isDesktopThreadSwitcherForwardInput(input({ type: "keyUp", key: "Control", control: false })),
    ).toBe(false);
    expect(
      isDesktopThreadSwitcherForwardInput(
        input({ type: "keyUp", key: "Control", control: false }),
        true,
      ),
    ).toBe(true);
    expect(
      isDesktopThreadSwitcherForwardInput(
        input({ type: "keyUp", key: "Tab", control: false }),
        true,
      ),
    ).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "Escape" }), true)).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "Escape" }), false)).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "Enter", control: false }), true)).toBe(
      true,
    );
    expect(
      isDesktopThreadSwitcherForwardInput(input({ key: "Enter", control: false }), false),
    ).toBe(false);
    expect(
      isDesktopThreadSwitcherForwardInput(input({ key: "ArrowDown", control: false }), true),
    ).toBe(true);
    expect(
      isDesktopThreadSwitcherForwardInput(input({ key: "ArrowUp", control: false }), true),
    ).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ control: false }))).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ meta: true }))).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ alt: true }))).toBe(false);
  });

  it("keeps the forwarded gesture active across Tab and arrow steps and normalizes events", () => {
    expect(keepsDesktopThreadSwitcherGestureActive(input({}))).toBe(true);
    expect(keepsDesktopThreadSwitcherGestureActive(input({ key: "ArrowDown" }))).toBe(true);
    expect(keepsDesktopThreadSwitcherGestureActive(input({ key: "ArrowUp" }))).toBe(true);
    expect(keepsDesktopThreadSwitcherGestureActive(input({ key: "Enter" }))).toBe(false);
    expect(
      toDesktopThreadSwitcherForwardInputEvent(
        input({ type: "keyUp", key: "Tab", control: false }),
      ),
    ).toEqual({ type: "keyUp", keyCode: "Control", modifiers: [] });
    expect(
      toDesktopThreadSwitcherForwardInputEvent(input({ key: "ISO_Left_Tab", shift: true })),
    ).toEqual({ type: "keyDown", keyCode: "Tab", modifiers: ["shift", "control"] });
    expect(toDesktopThreadSwitcherForwardInputEvent(input({ key: "ArrowDown" }))).toEqual({
      type: "keyDown",
      keyCode: "Down",
      modifiers: ["control"],
    });
  });
});
