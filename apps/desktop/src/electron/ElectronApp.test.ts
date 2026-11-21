import { assert, describe, it } from "@effect/vitest";
import { beforeEach, vi } from "vite-plus/test";

const { getSystemLocaleMock, getUserDefaultMock } = vi.hoisted(() => ({
  getSystemLocaleMock: vi.fn(() => "en-GB"),
  getUserDefaultMock: vi.fn((_key: string) => false),
}));

vi.mock("electron", () => ({
  app: {
    getSystemLocale: getSystemLocaleMock,
  },
  systemPreferences: {
    getUserDefault: getUserDefaultMock,
  },
}));

import * as ElectronApp from "./ElectronApp.ts";

describe("ElectronApp", () => {
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
  });

  it("allows a system package wrapper to force packaged behavior", () => {
    assert.isTrue(ElectronApp.resolveIsPackaged(false, "1"));
    assert.isFalse(ElectronApp.resolveIsPackaged(false, undefined));
    assert.isTrue(ElectronApp.resolveIsPackaged(true, undefined));
  });

  it("lets a system package wrapper supply the packaged resources directory", () => {
    assert.equal(
      ElectronApp.resolveResourcesPath(
        "/nix/store/electron/resources",
        " /nix/store/t3/resources ",
      ),
      "/nix/store/t3/resources",
    );
    assert.equal(
      ElectronApp.resolveResourcesPath("/opt/T3 Code/resources", undefined),
      "/opt/T3 Code/resources",
    );
    assert.equal(
      ElectronApp.resolveResourcesPath("/opt/T3 Code/resources", " "),
      "/opt/T3 Code/resources",
    );
  });

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });
});
