import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 6],
    ["the manual update notice and Update everything", "manual", 7],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});

function localFeedUpdate(
  phase: NonNullable<DesktopUpdateState["localFeed"]>["phase"],
  overrides: Partial<DesktopUpdateState> & {
    readonly errorLogPath?: string | null;
    readonly rollback?: NonNullable<DesktopUpdateState["localFeed"]>["rollback"];
  } = {},
): DesktopUpdateState {
  const { errorLogPath = null, rollback = null, ...stateOverrides } = overrides;
  return {
    enabled: true,
    status:
      phase === "up-to-date"
        ? "up-to-date"
        : phase === "changes-available"
          ? "available"
          : phase === "build-failed"
            ? "error"
            : "downloading",
    channel: "latest",
    currentVersion: "0.0.50",
    hostArch: "x64",
    appArch: "x64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: phase === "build-failed" ? "Typecheck failed" : null,
    errorContext: phase === "build-failed" ? "install" : null,
    canRetry: phase === "build-failed",
    localFeed: { phase, errorLogPath, rollback },
    ...stateOverrides,
  };
}

describe("SidebarUpdatePill local checkout feed", () => {
  it("checks the local checkout when up to date", async () => {
    const state = localFeedUpdate("up-to-date");
    const checkForUpdate = vi.fn(async () => ({ checked: true, state }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(state);
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(
      screen.getByRole("button", { name: "Local checkout up to date: Click to check for changes" }),
    );
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("rebuilds and restarts in one click when local changes are available", async () => {
    const state = localFeedUpdate("changes-available");
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: false,
      state: localFeedUpdate("restarting"),
    }));
    using _bridge = stubGlobal("desktopBridge", { installUpdate });
    setup(state, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(
      screen.getByRole("button", {
        name: "Local changes ready. Click to rebuild and restart.",
      }),
    );
    expect(installUpdate).toHaveBeenCalledOnce();
  });

  it("renders active building state as disabled and allows retrying a failed build", async () => {
    setup(localFeedUpdate("building"));
    await using screen = await render(<SidebarUpdatePill />);
    const buildingButton = screen.getByRole("button", { name: "Building local changes…" });
    await expect.element(buildingButton).toHaveAttribute("aria-disabled", "true");

    const failed = localFeedUpdate("build-failed", {
      message: "tsc exited with code 2",
      errorLogPath: "/tmp/t3code-local.log",
    });
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: false,
      state: localFeedUpdate("restarting"),
    }));
    using _bridge = stubGlobal("desktopBridge", { installUpdate });
    mocks.update = failed;
    mocks.notify();

    await userEvent.click(
      screen.getByRole("button", {
        name: "Local build failed. Click to retry. tsc exited with code 2 (Log: /tmp/t3code-local.log)",
      }),
    );
    expect(installUpdate).toHaveBeenCalledOnce();
  });

  it("surfaces rollback details in a popover with rebuild and dismiss actions", async () => {
    const state = localFeedUpdate("changes-available", {
      rollback: {
        reason: "Startup timed out waiting for backend.",
        logPath: "/tmp/t3code-rollback.log",
      },
    });
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: false,
      state: localFeedUpdate("restarting"),
    }));
    const dismissLocalUpdateRollback = vi.fn(async () => localFeedUpdate("changes-available"));
    using _bridge = stubGlobal("desktopBridge", { installUpdate, dismissLocalUpdateRollback });
    setup(state);
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: "Rolled back to previous build" }));
    await expect.element(page.getByText("Startup timed out waiting for backend.")).toBeVisible();
    await expect.element(page.getByText("/tmp/t3code-rollback.log")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Rebuild & restart" }));
    expect(installUpdate).toHaveBeenCalledOnce();

    await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
    expect(dismissLocalUpdateRollback).toHaveBeenCalledOnce();
  });
});
