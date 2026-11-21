import type * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

import { isDesktopThreadSwitcherForwardInput } from "./DesktopThreadSwitcher.ts";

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
  it("forwards Ctrl+Tab and active gesture Control release or Escape from focused previews", () => {
    expect(isDesktopThreadSwitcherForwardInput(input({}))).toBe(true);
    expect(
      isDesktopThreadSwitcherForwardInput(input({ type: "keyUp", key: "Control", control: false })),
    ).toBe(false);
    expect(
      isDesktopThreadSwitcherForwardInput(
        input({ type: "keyUp", key: "Control", control: false }),
        true,
      ),
    ).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "Escape" }), true)).toBe(true);
    expect(isDesktopThreadSwitcherForwardInput(input({ key: "Escape" }), false)).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ control: false }))).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ meta: true }))).toBe(false);
    expect(isDesktopThreadSwitcherForwardInput(input({ alt: true }))).toBe(false);
  });
});
