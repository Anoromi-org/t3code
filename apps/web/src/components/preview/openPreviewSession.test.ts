import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as browserDefaults from "~/browser/browserDefaults";
import {
  BrowserSettingsReadError,
  openFileInPreview,
  openFileInSystemBrowser,
  openUrlInPreview,
} from "~/browser/openFileInPreview";
import * as previewRuntime from "~/browser/previewRuntime";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  hostRightPanel,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "~/previewStateStore";

import { addBrowserSurface } from "./addBrowserSurface";
import { openPreviewSession } from "./openPreviewSession";

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: {
    _tag: "Loading",
    url: "https://t3.chat/",
    title: "",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-11T23:00:00.000Z",
};

beforeEach(() => {
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openPreviewSession", () => {
  it("duplicates a browser beside its source using its URL, profile, viewport and runtime", async () => {
    const source: PreviewSessionSnapshot = {
      ...snapshot,
      profileId: "work",
      viewport: { _tag: "freeform", width: 800, height: 600 },
      runtime: "server",
    };
    const panels = useRightPanelStore.getState();
    panels.openBrowser(threadRef, source.tabId);
    panels.openBrowser(threadRef, "other-tab");
    const openPreview = vi.fn(async () =>
      AsyncResult.success({ ...source, tabId: "duplicate-tab" }),
    );

    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: source });

    expect(openPreview).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        url: "https://t3.chat/",
        profileId: "work",
        viewport: source.viewport,
        runtime: "server",
        zoomFactor: 1,
        colorScheme: "system",
      },
    });
    const state = useRightPanelStore.getState();
    expect(Object.values(state.byThreadKey)[0]?.surfaces.map((surface) => surface.id)).toEqual([
      `browser:${source.tabId}`,
      "browser:duplicate-tab",
      "browser:other-tab",
    ]);
    expect(selectActiveRightPanelSurface(state.byThreadKey, threadRef)?.id).toBe(
      "browser:duplicate-tab",
    );

    const failed = await addBrowserSurface({
      threadRef,
      duplicateFrom: source,
      openPreview: async () => AsyncResult.failure(Cause.fail(new Error("offline"))),
    });
    expect(failed._tag).toBe("Failure");
    expect(useRightPanelStore.getState().byThreadKey).toBe(state.byThreadKey);

    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    const clientRendered = { ...source, runtime: undefined };
    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: clientRendered });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ runtime: expect.anything() }),
    });
  });

  it.each(["session", "link"] as const)(
    "does not open a %s with unread settings and uses the saved profile on retry",
    async (entryPoint) => {
      const failure = new Error("Settings read failed");
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockRejectedValueOnce(failure);
      const viewport = { _tag: "freeform", width: 1280, height: 720 } as const;
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        browserDefaultViewport: viewport,
        browserDefaultProfileId: "work",
        browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      });
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      const input = { openPreview, threadRef, url: "https://t3.chat/" };
      const open = entryPoint === "session" ? openPreviewSession : openUrlInPreview;

      const result = await open(input);

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(Cause.squash(result.cause)).toBeInstanceOf(BrowserSettingsReadError);
        expect(Cause.squash(result.cause)).toMatchObject({ cause: failure });
      }
      expect(openPreview).not.toHaveBeenCalled();
      expect(readThreadPreviewState(threadRef).snapshot).toBeNull();
      expect(readThreadPreviewState(threadRef).recentlySeenUrls).toEqual([]);

      await expect(open(input)).resolves.toMatchObject({ _tag: "Success" });
      expect(openPreview).toHaveBeenCalledExactlyOnceWith({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          url: input.url,
          viewport,
          profileId: "work",
        },
      });
    },
  );
});

describe("openUrlInPreview from a link", () => {
  it.each(["link"] as const)(
    "opens a side chat's %s in the parent's browser panel after the pane unmounts",
    async (entryPoint) => {
      const sideChatRef = { ...threadRef, threadId: "side-chat" as ScopedThreadRef["threadId"] };
      const unhost = hostRightPanel(sideChatRef, threadRef);
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      vi.spyOn(previewRuntime, "isPreviewAvailableFor").mockReturnValue(true);
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockImplementation(async () => {
        unhost();
        return browserDefaults.getBrowserDefaults();
      });

      if (entryPoint === "link") {
        await openUrlInPreview({ openPreview, threadRef: sideChatRef, url: "https://t3.chat/" });
      } else {
        await openFileInPreview({
          threadRef: sideChatRef,
          filePath: "/repo/index.html",
          workspaceRoot: "/repo",
          httpBaseUrl: "http://localhost:3000",
          createAssetUrl: async () => {
            unhost();
            return AsyncResult.success({ relativeUrl: "/assets/index.html", expiresAt: 0 });
          },
          openPreview,
        });
      }

      expect(openPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ threadId: threadRef.threadId }),
        }),
      );
      expect(readThreadPreviewState(threadRef).activeTabId).toBe(snapshot.tabId);
      expect(readThreadPreviewState(sideChatRef).sessions).toEqual({});
      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.kind,
      ).toBe("preview");
    },
  );

  // regression: #16961 a background link open switched the active preview tab
  it("keeps the current tab active for a background open", async () => {
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "tab-current" });

    await openUrlInPreview({
      openPreview: async () => AsyncResult.success(snapshot),
      threadRef,
      url: "https://t3.chat/",
      background: true,
    });

    const state = readThreadPreviewState(threadRef);
    expect(state.activeTabId).toBe("tab-current");
    expect(Object.keys(state.sessions).toSorted()).toEqual(["tab-1", "tab-current"]);
  });
});

describe("openFileInSystemBrowser", () => {
  it("opens workspace, outside-workspace, and draft HTML files via signed asset URLs", async () => {
    const createAssetUrl = vi.fn(async () =>
      AsyncResult.success({ relativeUrl: "/api/assets/token-1/index.html", expiresAt: 0 }),
    );
    const openExternal = vi.fn(async () => undefined);

    const workspaceResult = await openFileInSystemBrowser({
      environmentId: threadRef.environmentId,
      threadRef,
      filePath: "/repo/reports/index.html",
      workspaceRoot: "/repo",
      httpBaseUrl: "https://remote.example.ts.net",
      createAssetUrl,
      openExternal,
    });
    expect(workspaceResult._tag).toBe("Success");
    expect(createAssetUrl).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        resource: {
          _tag: "workspace-file",
          threadId: threadRef.threadId,
          path: "/repo/reports/index.html",
        },
      },
    });
    expect(openExternal).toHaveBeenLastCalledWith(
      "https://remote.example.ts.net/api/assets/token-1/index.html",
    );

    const hostResult = await openFileInSystemBrowser({
      environmentId: threadRef.environmentId,
      threadRef,
      filePath: "/tmp/catalog/index.html",
      search: "?tab=metrics",
      hash: "#charts",
      workspaceRoot: "/repo",
      httpBaseUrl: "http://127.0.0.1:3773",
      createAssetUrl,
      openExternal,
    });
    expect(hostResult._tag).toBe("Success");
    expect(createAssetUrl).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        resource: {
          _tag: "media-file",
          threadId: threadRef.threadId,
          path: "/tmp/catalog/index.html",
        },
      },
    });
    expect(openExternal).toHaveBeenLastCalledWith(
      "http://127.0.0.1:3773/api/assets/token-1/index.html?tab=metrics#charts",
    );

    vi.spyOn(previewRuntime, "isPreviewAvailableFor").mockReturnValue(true);
    const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
    const integratedHostResult = await openFileInPreview({
      threadRef,
      filePath: async () => "/tmp/catalog/index.html",
      search: "?view=raw",
      hash: "#section-2",
      workspaceRoot: "/repo",
      httpBaseUrl: "https://remote.example.ts.net",
      createAssetUrl,
      openPreview,
    });
    expect(integratedHostResult._tag).toBe("Success");
    expect(openPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: threadRef.environmentId,
        input: expect.objectContaining({
          url: "https://remote.example.ts.net/api/assets/token-1/index.html?view=raw#section-2",
        }),
      }),
    );

    const draftResult = await openFileInSystemBrowser({
      environmentId: threadRef.environmentId,
      threadRef,
      draft: true,
      filePath: "/repo/reports/index.html",
      workspaceRoot: "/repo",
      httpBaseUrl: "http://127.0.0.1:3773",
      createAssetUrl,
      openExternal,
    });
    expect(draftResult._tag).toBe("Success");
    expect(createAssetUrl).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        resource: {
          _tag: "draft-workspace-file",
          cwd: "/repo",
          path: "reports/index.html",
        },
      },
    });
  });

  it("returns a failure when external link opening rejects", async () => {
    const failed = await openFileInSystemBrowser({
      environmentId: threadRef.environmentId,
      threadRef,
      filePath: "/repo/index.html",
      workspaceRoot: "/repo",
      httpBaseUrl: "http://127.0.0.1:3773",
      createAssetUrl: async () =>
        AsyncResult.success({ relativeUrl: "/api/assets/token-2/index.html", expiresAt: 0 }),
      openExternal: async () => {
        throw new Error("Pop-up blocked");
      },
    });
    expect(failed._tag).toBe("Failure");
    if (failed._tag === "Failure") {
      expect(Cause.squash(failed.cause)).toMatchObject({ message: "Pop-up blocked" });
    }
  });

  it("reserves a blank web tab before awaiting async path/asset resolution and closes it on failure", async () => {
    const events: string[] = [];
    const navigated: Array<{ href: string; rel: string }> = [];
    const closeTab = vi.fn(() => {
      events.push("close-tab");
    });
    const openTab = vi.fn(() => {
      events.push("window.open");
      const anchor = {
        href: "",
        rel: "",
        click() {
          events.push("navigate");
          navigated.push({ href: this.href, rel: this.rel });
        },
      };
      return {
        opener: {} as Window | null,
        close: closeTab,
        document: {
          createElement: () => anchor,
          body: { append: vi.fn() },
        },
      };
    });
    vi.stubGlobal("window", { open: openTab });
    try {
      const success = await openFileInSystemBrowser({
        environmentId: threadRef.environmentId,
        threadRef,
        filePath: async () => {
          events.push("resolve-path");
          return "/repo/index.html";
        },
        workspaceRoot: "/repo",
        httpBaseUrl: "https://remote.example.ts.net",
        createAssetUrl: async () => {
          events.push("create-asset-url");
          return AsyncResult.success({ relativeUrl: "/api/assets/tok/index.html", expiresAt: 0 });
        },
      });
      expect(success._tag).toBe("Success");
      expect(events).toEqual(["window.open", "resolve-path", "create-asset-url", "navigate"]);
      expect(navigated).toEqual([
        { href: "https://remote.example.ts.net/api/assets/tok/index.html", rel: "noreferrer" },
      ]);
      expect(closeTab).not.toHaveBeenCalled();

      events.length = 0;
      const failed = await openFileInSystemBrowser({
        environmentId: threadRef.environmentId,
        threadRef,
        filePath: "/repo/missing.html",
        workspaceRoot: "/repo",
        httpBaseUrl: "https://remote.example.ts.net",
        createAssetUrl: async () => {
          events.push("create-asset-url");
          return AsyncResult.failure(Cause.fail(new Error("Not found")));
        },
      });
      expect(failed._tag).toBe("Failure");
      expect(events).toEqual(["window.open", "create-asset-url", "close-tab"]);
      expect(closeTab).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
