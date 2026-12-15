import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import {
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateActionError,
  getDesktopUpdateIdleTooltip,
  installDesktopUpdate,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("desktop update button state", () => {
  it("explains a restart refused because the downloaded version changed", () => {
    const result = {
      accepted: false,
      completed: false,
      state: { ...baseState, status: "downloaded" as const, downloadedVersion: "1.2.0" },
    };
    expect(getDesktopUpdateActionError(result, "1.1.0")).toContain("1.2.0");
    expect(getDesktopUpdateActionError(result, "1.2.0")).toBeNull();
    expect(getDesktopUpdateActionError(result)).toBeNull();
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });

  it("maps local checkout feed phases to rebuild actions, busy state, and tooltips", () => {
    const upToDate: DesktopUpdateState = {
      ...baseState,
      status: "up-to-date",
      localFeed: { phase: "up-to-date", errorLogPath: null, rollback: null },
    };
    expect(resolveDesktopUpdateButtonAction(upToDate)).toBe("none");
    expect(getDesktopUpdateIdleTooltip(upToDate)).toEqual({
      title: "Local checkout up to date",
      detail: "Click to check for changes",
    });

    const changesAvailable: DesktopUpdateState = {
      ...baseState,
      status: "available",
      localFeed: { phase: "changes-available", errorLogPath: null, rollback: null },
    };
    expect(resolveDesktopUpdateButtonAction(changesAvailable)).toBe("rebuild");
    expect(isDesktopUpdateButtonDisabled(changesAvailable)).toBe(false);
    expect(getDesktopUpdateButtonTooltip(changesAvailable)).toBe(
      "Local changes ready. Click to rebuild and restart.",
    );

    const building: DesktopUpdateState = {
      ...baseState,
      status: "downloading",
      localFeed: { phase: "building", errorLogPath: null, rollback: null },
    };
    expect(resolveDesktopUpdateButtonAction(building)).toBe("none");
    expect(isDesktopUpdateButtonDisabled(building)).toBe(true);
    expect(getDesktopUpdateButtonTooltip(building)).toBe("Building local changes…");

    const buildFailed: DesktopUpdateState = {
      ...baseState,
      status: "error",
      message: "tsc failed",
      errorContext: "install",
      canRetry: true,
      localFeed: {
        phase: "build-failed",
        errorLogPath: "/tmp/t3code-local.log",
        rollback: null,
      },
    };
    expect(resolveDesktopUpdateButtonAction(buildFailed)).toBe("rebuild");
    expect(getDesktopUpdateButtonTooltip(buildFailed)).toBe(
      "tsc failed (Log: /tmp/t3code-local.log)",
    );
  });
});
