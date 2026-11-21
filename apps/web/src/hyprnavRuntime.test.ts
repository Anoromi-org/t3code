import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type DesktopHyprnavSyncInput, PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  attachHyprnavWebSocketTicket,
  computeActiveHyprnavCleanup,
  createCancelableHyprnavDelay,
  createActiveHyprnavRequestKey,
  HYPRNAV_CREDENTIAL_REFRESH_DELAY_MS,
  hyprnavCredentialRefreshDelay,
  hyprnavCredentialRefreshRequest,
  hyprnavPublicationTargetFromRequest,
  hyprnavSyncNeedsScopeRetry,
  type HyprnavPublicationHistory,
  isHyprnavDesktopRuntimeAvailable,
  loadHyprnavPublicationHistory,
  markActiveHyprnavPublicationAttempt,
  preferredEditorForHyprnav,
  persistHyprnavPublicationHistory,
  publishHyprnavRequests,
  recordActiveHyprnavPublication,
  resolveActiveHyprnavSyncTarget,
  resolveEffectiveHyprnavSettings,
  syncHyprnavWithRetry,
} from "./hyprnavRuntime";

const request = {
  projectRoot: "/repo",
  worktreePath: "/repo/worktree",
  threadId: "thread-1",
  threadTitle: "Thread",
  hyprnav: { bindings: [] },
  lock: true,
} as const;

describe("hyprnavRuntime", () => {
  it("refreshes credentials without locking and keeps unsettled browser clears", () => {
    const first = { ...request, browserTabs: [], clearBrowserTabs: [6] };
    // A `tab clear` failed (warning on an ok result): the refresh retries it.
    expect(hyprnavCredentialRefreshRequest(first, false)).toEqual({ ...first, lock: false });
    // Once settled, a refresh has nothing left to clear.
    expect(hyprnavCredentialRefreshRequest(first, true)).toEqual({
      ...first,
      clearBrowserTabs: [],
      lock: false,
    });
  });

  it("keeps published titles when restoring a publication target from a request", () => {
    expect(
      hyprnavPublicationTargetFromRequest({
        ...request,
        projectTitle: "Repo",
        worktreeTitle: "feature/x",
      }),
    ).toEqual({
      projectRoot: "/repo",
      worktreePath: "/repo/worktree",
      threadId: "thread-1",
      threadTitle: "Thread",
      projectTitle: "Repo",
      worktreeTitle: "feature/x",
    });
  });

  it("keys publication by semantic inputs instead of projection object identity", () => {
    const input = {
      target: {
        projectRoot: "/repo",
        worktreePath: "/repo/worktree",
        threadId: ThreadId.make("thread-1"),
        threadTitle: "Thread",
        projectTitle: "Repo",
        worktreeTitle: "feature/x",
      },
      settings: { bindings: [] },
      availableEditors: ["zed" as const],
      preferredEditor: "zed" as const,
    };
    expect(createActiveHyprnavRequestKey(input)).toBe(
      createActiveHyprnavRequestKey({
        target: { ...input.target },
        settings: { ...input.settings },
        availableEditors: [...input.availableEditors],
        preferredEditor: input.preferredEditor,
      }),
    );
    // Renaming the project or switching the branch republishes the titles.
    expect(createActiveHyprnavRequestKey(input)).not.toBe(
      createActiveHyprnavRequestKey({
        ...input,
        target: { ...input.target, projectTitle: "Other" },
      }),
    );
    expect(createActiveHyprnavRequestKey(input)).not.toBe(
      createActiveHyprnavRequestKey({
        ...input,
        target: { ...input.target, worktreeTitle: "main" },
      }),
    );
  });

  it("republishes on preferred-editor changes only when a binding opens the editor", () => {
    const base = {
      target: {
        projectRoot: "/repo",
        worktreePath: null,
        threadId: ThreadId.make("thread-1"),
        threadTitle: "Thread",
        projectTitle: "Repo",
        worktreeTitle: "main",
      },
      availableEditors: ["zed" as const, "vscode" as const],
    };
    const withoutEditor = { ...base, settings: { bindings: [] } };
    expect(createActiveHyprnavRequestKey({ ...withoutEditor, preferredEditor: "zed" })).toBe(
      createActiveHyprnavRequestKey({ ...withoutEditor, preferredEditor: "vscode" }),
    );

    const withEditor = {
      ...base,
      settings: {
        bindings: [
          {
            id: "editor",
            slot: 2,
            scope: "worktree" as const,
            workspace: { mode: "managed" as const },
            action: "open-favorite-editor" as const,
          },
        ],
      },
    };
    expect(createActiveHyprnavRequestKey({ ...withEditor, preferredEditor: "zed" })).not.toBe(
      createActiveHyprnavRequestKey({ ...withEditor, preferredEditor: "vscode" }),
    );
  });

  it("retries transient results and returns the final result", async () => {
    const sync = vi
      .fn()
      .mockResolvedValueOnce({ status: "unavailable", message: "starting" })
      .mockResolvedValueOnce({ status: "error", message: "temporary" })
      .mockResolvedValueOnce({ status: "ok", message: null });
    const wait = vi.fn(async () => undefined);
    await expect(
      syncHyprnavWithRetry({ sync, request, retryDelaysMs: [10, 20], wait }),
    ).resolves.toEqual({ status: "ok", message: null });
    expect(sync).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[10], [20]]);

    const failedSync = vi.fn(async () => ({
      status: "unavailable" as const,
      message: "missing",
    }));
    await expect(
      syncHyprnavWithRetry({
        sync: failedSync,
        request,
        retryDelaysMs: [1],
        wait,
      }),
    ).resolves.toEqual({ status: "unavailable", message: "missing" });
    expect(failedSync).toHaveBeenCalledTimes(2);
  });

  it("keeps retrying when stale-worktree recovery omits requested scopes", () => {
    const scopedRequest: DesktopHyprnavSyncInput = {
      ...request,
      threadId: null,
      threadTitle: null,
      lock: false,
      hyprnav: {
        bindings: [
          {
            id: "project",
            slot: 1,
            scope: "project",
            workspace: { mode: "managed" },
            action: "nothing",
          },
          {
            id: "worktree",
            slot: 2,
            scope: "worktree",
            workspace: { mode: "managed" },
            action: "nothing",
          },
        ],
      },
    };

    expect(
      hyprnavSyncNeedsScopeRetry(scopedRequest, {
        status: "ok",
        message: null,
        appliedScopes: ["project"],
      }),
    ).toBe(true);
    expect(
      hyprnavSyncNeedsScopeRetry(scopedRequest, {
        status: "ok",
        message: null,
        appliedScopes: ["project", "worktree", "thread"],
      }),
    ).toBe(false);
    expect(hyprnavSyncNeedsScopeRetry(scopedRequest, { status: "ok", message: null })).toBe(false);
  });

  it("retries partial scope acknowledgements and reports exhausted retries", async () => {
    const scopedRequest: DesktopHyprnavSyncInput = {
      ...request,
      threadId: null,
      threadTitle: null,
      lock: false,
      hyprnav: {
        bindings: [
          {
            id: "worktree",
            slot: 2,
            scope: "worktree",
            workspace: { mode: "managed" },
            action: "nothing",
          },
        ],
      },
    };
    const sync = vi
      .fn()
      .mockResolvedValueOnce({ status: "ok", message: null, appliedScopes: ["project"] })
      .mockResolvedValueOnce({ status: "ok", message: null, appliedScopes: ["worktree"] });

    await expect(
      syncHyprnavWithRetry({
        sync,
        request: scopedRequest,
        retryDelaysMs: [1],
        wait: async () => undefined,
      }),
    ).resolves.toEqual({ status: "ok", message: null, appliedScopes: ["worktree"] });
    expect(sync).toHaveBeenCalledTimes(2);

    const partial = vi.fn(async () => ({
      status: "ok" as const,
      message: null,
      appliedScopes: ["project" as const],
    }));
    await expect(
      syncHyprnavWithRetry({
        sync: partial,
        request: scopedRequest,
        retryDelaysMs: [1],
        wait: async () => undefined,
      }),
    ).resolves.toEqual({
      status: "error",
      message: "Hyprnav did not apply every requested scope.",
      appliedScopes: ["project"],
    });
  });

  it("does not retry an obsolete publication after the active thread changes", async () => {
    let current = true;
    const sync = vi.fn(async () => ({
      status: "error" as const,
      message: "temporary",
    }));
    const onBeforeSync = vi.fn();
    const wait = vi.fn(async () => {
      current = false;
    });
    await expect(
      syncHyprnavWithRetry({
        sync,
        request,
        retryDelaysMs: [1],
        wait,
        isCurrent: () => current,
        onBeforeSync,
      }),
    ).resolves.toEqual({
      status: "error",
      message: "Hyprnav publication superseded.",
    });
    expect(sync).toHaveBeenCalledOnce();
    expect(onBeforeSync).toHaveBeenCalledOnce();
  });

  it("resolves a preferred editor only when a binding needs it", () => {
    const resolve = vi.fn(() => "vscode" as const);
    expect(preferredEditorForHyprnav([request], ["vscode"], resolve)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(
      preferredEditorForHyprnav(
        [
          {
            ...request,
            hyprnav: {
              bindings: [
                {
                  id: "editor",
                  slot: 2,
                  scope: "worktree",
                  workspace: { mode: "managed" },
                  action: "open-favorite-editor",
                },
              ],
            },
          },
        ],
        ["vscode"],
        resolve,
      ),
    ).toBe("vscode");
  });

  it("publishes enriched requests with one refreshed Corkdiff connection", async () => {
    const sync = vi.fn(async (_input: DesktopHyprnavSyncInput) => ({
      status: "ok" as const,
      message: null,
    }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      const resolveConnection = vi.fn(async () => ({
        serverUrl: "ws://127.0.0.1/ws?wsTicket=fresh",
        token: null,
      }));
      const resolveEditor = vi.fn(() => "vscode" as const);
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              hyprnav: {
                bindings: [
                  {
                    id: "editor",
                    slot: 2,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "open-favorite-editor",
                  },
                  {
                    id: "corkdiff",
                    slot: 8,
                    scope: "thread",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "{corkdiffLaunchCommand}",
                  },
                ],
              },
            },
          ],
          availableEditors: ["vscode"],
          resolvePreferredEditor: resolveEditor,
          resolveCorkdiffConnection: resolveConnection,
        }),
      ).resolves.toEqual({
        status: "ok",
        message: null,
        appliedScopes: ["worktree", "thread"],
      });
      expect(resolveConnection).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          preferredEditor: "vscode",
          corkdiffConnection: {
            serverUrl: "ws://127.0.0.1/ws?wsTicket=fresh",
            token: null,
          },
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("continues with independent targets after one target fails", async () => {
    vi.useFakeTimers();
    const sync = vi.fn(async (input: { projectRoot: string }) =>
      input.projectRoot === "/missing"
        ? { status: "error" as const, message: "project root missing" }
        : { status: "ok" as const, message: null },
    );
    const afterSync = vi.fn();
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      const publication = publishHyprnavRequests({
        requests: [
          { ...request, projectRoot: "/missing" },
          { ...request, projectRoot: "/healthy" },
        ],
        availableEditors: [],
        resolvePreferredEditor: () => null,
        onAfterSync: afterSync,
      });
      await vi.runAllTimersAsync();
      await expect(publication).resolves.toEqual({
        status: "error",
        message: "project root missing",
        appliedScopes: ["thread"],
      });
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: "/healthy" }));
      expect(afterSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("publishes unrelated targets when Corkdiff credential resolution fails", async () => {
    const sync = vi.fn(async () => ({ status: "ok" as const, message: null }));
    const beforeSync = vi.fn();
    const resolveConnection = vi.fn(async () => {
      throw new Error("ticket unavailable");
    });
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              hyprnav: {
                bindings: [
                  {
                    id: "corkdiff",
                    slot: 8,
                    scope: "thread",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "corkdiff {corkdiffServerUrl}",
                  },
                ],
              },
            },
            {
              ...request,
              threadId: "thread-2",
              hyprnav: {
                bindings: [
                  {
                    id: "corkdiff-2",
                    slot: 8,
                    scope: "thread",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "corkdiff {corkdiffServerUrl}",
                  },
                ],
              },
            },
            {
              ...request,
              projectRoot: "/independent",
              threadId: null,
              threadTitle: null,
              hyprnav: {
                bindings: [
                  {
                    id: "terminal",
                    slot: 1,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "nothing",
                  },
                ],
              },
              lock: false,
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
          resolveCorkdiffConnection: resolveConnection,
          onBeforeSync: beforeSync,
        }),
      ).resolves.toEqual({
        status: "error",
        message: "ticket unavailable",
        appliedScopes: ["thread", "worktree"],
      });
      expect(sync).toHaveBeenCalledTimes(3);
      expect(resolveConnection).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "thread-1",
          lock: true,
          clearBindings: [{ scope: "thread", slot: 8 }],
        }),
      );
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: "/independent" }));
      expect(beforeSync).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips repeated editor-dependent failures while publishing unrelated targets", async () => {
    const sync = vi.fn(async (_input: DesktopHyprnavSyncInput) => ({
      status: "ok" as const,
      message: null,
    }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    const editorBinding = {
      id: "editor",
      slot: 2,
      scope: "worktree" as const,
      workspace: { mode: "managed" as const },
      action: "open-favorite-editor" as const,
    };
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              projectRoot: "/one",
              threadId: null,
              lock: false,
              hyprnav: { bindings: [editorBinding] },
            },
            {
              ...request,
              projectRoot: "/two",
              threadId: null,
              lock: false,
              hyprnav: { bindings: [editorBinding] },
            },
            {
              ...request,
              projectRoot: "/independent",
              threadId: null,
              lock: false,
              hyprnav: { bindings: [{ ...editorBinding, action: "nothing" }] },
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
        }),
      ).resolves.toEqual({
        status: "unavailable",
        message: "No available favorite editor is configured.",
        appliedScopes: ["worktree"],
      });
      expect(sync).toHaveBeenCalledTimes(3);
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: "/independent" }));
      expect(sync.mock.calls.flatMap(([input]) => input.hyprnav.bindings)).not.toContainEqual(
        expect.objectContaining({ action: "open-favorite-editor" }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("publishes editor-independent bindings when no editor is available", async () => {
    const sync = vi.fn(async () => ({ status: "ok" as const, message: null }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              threadId: null,
              lock: false,
              hyprnav: {
                bindings: [
                  {
                    id: "terminal",
                    slot: 1,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "worktree-terminal",
                  },
                  {
                    id: "editor",
                    slot: 2,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "open-favorite-editor",
                  },
                ],
              },
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
        }),
      ).resolves.toEqual({
        status: "unavailable",
        message: "No available favorite editor is configured.",
        appliedScopes: ["worktree"],
      });
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          hyprnav: {
            bindings: [expect.objectContaining({ id: "terminal" })],
          },
          clearBindings: expect.arrayContaining([{ scope: "worktree", slot: 2 }]),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("resolves Corkdiff credentials for non-thread URL placeholders", async () => {
    const sync = vi.fn(async () => ({ status: "ok" as const, message: null }));
    const resolveConnection = vi.fn(async () => ({
      serverUrl: "ws://127.0.0.1/ws?token=fresh",
      token: null,
    }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              threadId: null,
              lock: false,
              hyprnav: {
                bindings: [
                  {
                    id: "url",
                    slot: 5,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "notify-send {corkdiffServerUrl}",
                  },
                ],
              },
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
          resolveCorkdiffConnection: resolveConnection,
        }),
      ).resolves.toEqual({
        status: "ok",
        message: null,
        appliedScopes: ["worktree"],
      });
      expect(resolveConnection).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          corkdiffConnection: {
            serverUrl: "ws://127.0.0.1/ws?token=fresh",
            token: null,
          },
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a non-thread Corkdiff launch binding without blocking other bindings", async () => {
    const sync = vi.fn(async () => ({ status: "ok" as const, message: null }));
    const resolveConnection = vi.fn();
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              threadId: null,
              lock: false,
              hyprnav: {
                bindings: [
                  {
                    id: "invalid-launch",
                    slot: 8,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "{corkdiffLaunchCommand}",
                  },
                  {
                    id: "terminal",
                    slot: 1,
                    scope: "worktree",
                    workspace: { mode: "managed" },
                    action: "nothing",
                  },
                ],
              },
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
          resolveCorkdiffConnection: resolveConnection,
        }),
      ).resolves.toEqual({
        status: "error",
        message: "Hyprnav command requires {corkdiffLaunchCommand} for this scope.",
        appliedScopes: ["worktree"],
      });
      expect(resolveConnection).not.toHaveBeenCalled();
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          hyprnav: { bindings: [expect.objectContaining({ id: "terminal" })] },
          clearBindings: expect.arrayContaining([{ scope: "worktree", slot: 8 }]),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reuses a batch-wide runtime-unavailable failure after retries", async () => {
    vi.useFakeTimers();
    const sync = vi.fn(async () => ({
      status: "unavailable" as const,
      message: "hyprnav is not installed or not available in PATH.",
    }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      const publication = publishHyprnavRequests({
        requests: [
          {
            ...request,
            projectRoot: "/one",
            threadId: null,
            lock: false,
            hyprnav: {
              bindings: [
                {
                  id: "terminal",
                  slot: 1,
                  scope: "worktree",
                  workspace: { mode: "managed" },
                  action: "nothing",
                },
              ],
            },
          },
          {
            ...request,
            projectRoot: "/two",
            threadId: null,
            lock: false,
            hyprnav: {
              bindings: [
                {
                  id: "terminal",
                  slot: 1,
                  scope: "worktree",
                  workspace: { mode: "managed" },
                  action: "nothing",
                },
              ],
            },
          },
        ],
        availableEditors: [],
        resolvePreferredEditor: () => null,
      });
      await vi.runAllTimersAsync();
      await expect(publication).resolves.toEqual({
        status: "unavailable",
        message: "hyprnav is not installed or not available in PATH.",
      });
      expect(sync).toHaveBeenCalledTimes(3);
      expect(sync).not.toHaveBeenCalledWith(expect.objectContaining({ projectRoot: "/two" }));
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("continues after a target-specific unavailable dependency", async () => {
    vi.useFakeTimers();
    const sync = vi.fn(async (input: { projectRoot: string }) =>
      input.projectRoot === "/socket-probe"
        ? {
            status: "unavailable" as const,
            message: "nvim is not installed or not available in PATH.",
          }
        : { status: "ok" as const, message: null },
    );
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    try {
      const publication = publishHyprnavRequests({
        requests: [
          { ...request, projectRoot: "/socket-probe" },
          { ...request, projectRoot: "/independent" },
        ],
        availableEditors: [],
        resolvePreferredEditor: () => null,
      });
      await vi.runAllTimersAsync();
      await expect(publication).resolves.toEqual({
        status: "unavailable",
        message: "nvim is not installed or not available in PATH.",
        appliedScopes: ["thread"],
      });
      expect(sync).toHaveBeenCalledTimes(4);
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: "/independent" }));
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("drops a publication superseded while resolving Corkdiff credentials", async () => {
    const sync = vi.fn(async () => ({ status: "ok" as const, message: null }));
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: sync },
    });
    let current = true;
    try {
      await expect(
        publishHyprnavRequests({
          requests: [
            {
              ...request,
              hyprnav: {
                bindings: [
                  {
                    id: "corkdiff",
                    slot: 8,
                    scope: "thread",
                    workspace: { mode: "managed" },
                    action: "shell-command",
                    command: "{corkdiffLaunchCommand}",
                  },
                ],
              },
            },
          ],
          availableEditors: [],
          resolvePreferredEditor: () => null,
          resolveCorkdiffConnection: async () => {
            current = false;
            return {
              serverUrl: "ws://127.0.0.1/ws?wsTicket=fresh",
              token: null,
            };
          },
          isCurrent: () => current,
        }),
      ).resolves.toEqual({
        status: "error",
        message: "Hyprnav publication superseded.",
      });
      expect(sync).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("targets threads using the runtime primary environment UUID, not the desktop bootstrap id", () => {
    const primaryEnvironmentId = EnvironmentId.make("55d399e3-b31f-4111-b7dd-09ff93d9bb77");
    const project = {
      environmentId: primaryEnvironmentId,
      id: ProjectId.make("project-1"),
      title: "Repo",
      workspaceRoot: "/repo",
    };
    const thread = {
      environmentId: primaryEnvironmentId,
      id: ThreadId.make("thread-1"),
      projectId: ProjectId.make("project-1"),
      title: "Thread",
      branch: "feature/x",
      worktreePath: "/repo/worktree",
    };
    expect(
      resolveActiveHyprnavSyncTarget({ primaryEnvironmentId, project, thread } as never),
    ).toEqual({
      projectRoot: "/repo",
      worktreePath: "/repo/worktree",
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Thread",
      projectTitle: "Repo",
      worktreeTitle: "feature/x",
    });
    expect(
      resolveActiveHyprnavSyncTarget({
        primaryEnvironmentId,
        project,
        thread: { ...thread, branch: null },
      } as never)?.worktreeTitle,
    ).toBe("worktree");
    expect(
      resolveActiveHyprnavSyncTarget({
        primaryEnvironmentId,
        project,
        thread: { ...thread, branch: null, worktreePath: null },
      } as never)?.worktreeTitle,
    ).toBe("repo");
    expect(
      resolveActiveHyprnavSyncTarget({
        primaryEnvironmentId,
        project,
        thread: { ...thread, environmentId: PRIMARY_LOCAL_ENVIRONMENT_ID },
      } as never),
    ).toBeNull();
    expect(
      resolveActiveHyprnavSyncTarget({ primaryEnvironmentId: null, project, thread } as never),
    ).toBeNull();
    const defaults = { bindings: [] };
    expect(resolveEffectiveHyprnavSettings(null, defaults)).toBe(defaults);
    const override = { bindings: [] };
    expect(resolveEffectiveHyprnavSettings(override, defaults)).toBe(override);
  });

  it("tracks cleanup independently for project, worktree, and thread scopes", () => {
    const target = {
      projectRoot: "/repo",
      worktreePath: "/repo/worktree",
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Thread",
    };
    const history: HyprnavPublicationHistory = new Map();
    recordActiveHyprnavPublication({
      history,
      target,
      settings: {
        bindings: [
          {
            id: "project-old",
            slot: 1,
            scope: "project",
            workspace: { mode: "managed" },
            name: "Project",
            action: "nothing",
          },
          {
            id: "worktree",
            slot: 2,
            scope: "worktree",
            workspace: { mode: "managed" },
            name: "Editor",
            action: "nothing",
          },
          {
            id: "thread-old",
            slot: 8,
            scope: "thread",
            workspace: { mode: "managed" },
            action: "nothing",
          },
        ],
      },
    });
    expect(
      computeActiveHyprnavCleanup({
        history,
        target,
        settings: {
          bindings: [
            {
              id: "project-new",
              slot: 3,
              scope: "project",
              workspace: { mode: "managed" },
              action: "nothing",
            },
            {
              id: "worktree",
              slot: 2,
              scope: "worktree",
              workspace: { mode: "managed" },
              action: "nothing",
            },
          ],
        },
      }),
    ).toEqual({
      clearBindings: [
        { scope: "project", slot: 1 },
        { scope: "thread", slot: 8 },
      ],
      clearNames: [{ scope: "worktree", slot: 2 }],
    });
    expect(
      computeActiveHyprnavCleanup({
        history,
        target: { ...target, threadId: ThreadId.make("thread-2") },
        settings: { bindings: [] },
      }),
    ).toEqual({
      clearBindings: [
        { scope: "project", slot: 1 },
        { scope: "worktree", slot: 2 },
      ],
      clearNames: [],
    });
  });

  it("retains cleanup from attempted state until a later publication is acknowledged", () => {
    const target = {
      projectRoot: "/repo",
      worktreePath: null,
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Thread",
    };
    const history: HyprnavPublicationHistory = new Map();
    const initial = {
      bindings: [
        {
          id: "terminal",
          slot: 1,
          scope: "project" as const,
          workspace: { mode: "managed" as const },
          action: "nothing" as const,
        },
      ],
    };
    recordActiveHyprnavPublication({ history, target, settings: initial });
    markActiveHyprnavPublicationAttempt({
      history,
      target,
      settings: { bindings: [] },
    });

    expect(
      computeActiveHyprnavCleanup({
        history,
        target,
        settings: { bindings: [] },
      }),
    ).toEqual({
      clearBindings: [{ scope: "project", slot: 1 }],
      clearNames: [],
    });
    recordActiveHyprnavPublication({
      history,
      target,
      settings: { bindings: [] },
    });
    expect(
      computeActiveHyprnavCleanup({
        history,
        target,
        settings: { bindings: [] },
      }),
    ).toEqual({
      clearBindings: [],
      clearNames: [],
    });
  });

  it("keeps cleanup pending for scopes omitted by stale-target recovery", () => {
    const target = {
      projectRoot: "/repo",
      worktreePath: "/repo/worktree",
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Thread",
    };
    const history: HyprnavPublicationHistory = new Map();
    recordActiveHyprnavPublication({
      history,
      target,
      settings: {
        bindings: [
          {
            id: "project",
            slot: 1,
            scope: "project",
            workspace: { mode: "managed" },
            action: "nothing",
          },
          {
            id: "worktree",
            slot: 2,
            scope: "worktree",
            workspace: { mode: "managed" },
            action: "nothing",
          },
          {
            id: "thread",
            slot: 8,
            scope: "thread",
            workspace: { mode: "managed" },
            action: "nothing",
          },
        ],
      },
    });

    recordActiveHyprnavPublication({
      history,
      target,
      settings: { bindings: [] },
      appliedScopes: ["project"],
    });

    expect(
      computeActiveHyprnavCleanup({
        history,
        target,
        settings: { bindings: [] },
      }),
    ).toEqual({
      clearBindings: [
        { scope: "worktree", slot: 2 },
        { scope: "thread", slot: 8 },
      ],
      clearNames: [],
    });
  });

  it("detects whether the platform exposed the optional Hyprnav bridge", () => {
    vi.stubGlobal("window", { desktopBridge: {} });
    expect(isHyprnavDesktopRuntimeAvailable()).toBe(false);
    vi.stubGlobal("window", {
      desktopBridge: { syncHyprnavEnvironment: vi.fn() },
    });
    expect(isHyprnavDesktopRuntimeAvailable()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("persists minimal publication history across renderer restarts", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const target = {
      projectRoot: "/repo",
      worktreePath: null,
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Thread",
    };
    const history: HyprnavPublicationHistory = new Map();
    recordActiveHyprnavPublication({
      history,
      target,
      settings: {
        bindings: [
          {
            id: "secret-command",
            slot: 7,
            scope: "project",
            workspace: { mode: "managed" },
            name: "Named",
            action: "shell-command",
            command: "do-not-persist --token secret",
          },
        ],
      },
    });
    persistHyprnavPublicationHistory(history, storage);
    expect([...values.values()][0]).not.toContain("do-not-persist");

    const restored = loadHyprnavPublicationHistory(storage);
    expect(
      computeActiveHyprnavCleanup({
        history: restored,
        target,
        settings: { bindings: [] },
      }),
    ).toEqual({
      clearBindings: [{ scope: "project", slot: 7 }],
      clearNames: [],
    });
    values.set("t3code:hyprnav-publication-history:v1", "{broken");
    expect(loadHyprnavPublicationHistory(storage).size).toBe(0);
  });

  it("replaces legacy credentials and schedules Corkdiff refresh before ticket expiry", () => {
    expect(
      attachHyprnavWebSocketTicket(
        "ws://127.0.0.1:3000/?token=old&wsToken=older&wsTicket=leaked",
        "fresh",
      ),
    ).toBe("ws://127.0.0.1:3000/ws?token=fresh");
    expect(
      hyprnavCredentialRefreshDelay({
        bindings: [
          {
            id: "corkdiff",
            slot: 8,
            scope: "thread",
            workspace: { mode: "managed" },
            action: "shell-command",
            command: "corkdiff {corkdiffServerUrl}",
          },
        ],
      }),
    ).toBe(HYPRNAV_CREDENTIAL_REFRESH_DELAY_MS);
    expect(hyprnavCredentialRefreshDelay({ bindings: [] })).toBeNull();
    expect(HYPRNAV_CREDENTIAL_REFRESH_DELAY_MS).toBeLessThan(5 * 60_000);
  });

  it("cancels and wakes a pending credential refresh", async () => {
    vi.useFakeTimers();
    try {
      const delay = createCancelableHyprnavDelay();
      const pending = delay.wait(HYPRNAV_CREDENTIAL_REFRESH_DELAY_MS);
      expect(vi.getTimerCount()).toBe(1);
      delay.cancel();
      await expect(pending).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
