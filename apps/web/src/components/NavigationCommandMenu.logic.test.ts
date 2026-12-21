import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";

import {
  buildNavigationCommandResults,
  NAVIGATION_COMMAND_SCOPE_STORAGE_KEY,
  parseNavigationCommandScope,
  readNavigationCommandScope,
  resolveDraftProjectKeys,
  resolveNavigationScopeArrowKey,
  resolveProjectDraftId,
  writeNavigationCommandScope,
} from "./NavigationCommandMenu.logic";

const project = {
  id: "project-nav",
  environmentId: "environment-nav",
  title: "Navigation project",
  workspaceRoot: "/workspace/navigation",
  createdAt: "2026-07-10T00:00:00.000Z",
  updatedAt: "2026-07-10T00:00:00.000Z",
} as EnvironmentProject;

const thread = {
  id: "thread-nav",
  environmentId: project.environmentId,
  projectId: project.id,
  title: "Fix command hotkeys",
  branch: "feature/hotkeys",
  worktreePath: null,
  createdAt: "2026-07-10T00:00:00.000Z",
  updatedAt: "2026-07-11T00:00:00.000Z",
  latestUserMessageAt: null,
  archivedAt: null,
  lineage: { rootThreadId: "thread-nav", parentThreadId: null, relationshipToParent: null },
} as EnvironmentThreadShell;

describe("buildNavigationCommandResults", () => {
  it("shows recent threads when the query is empty", () => {
    expect(
      buildNavigationCommandResults({ query: "", projects: [project], threads: [thread] }),
    ).toMatchObject([{ type: "thread", title: "Fix command hotkeys", thread }]);
  });

  it("labels every grouped sibling when their logical project has a draft", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com:t3tools/t3code",
      displayName: "t3code",
      name: "t3code",
      rootPath: "/workspace/t3code",
    };
    const sibling = {
      ...project,
      id: "project-nav-sibling",
      workspaceRoot: "/workspace/t3code-sibling",
      repositoryIdentity,
    } as EnvironmentProject;
    const groupedProject = {
      ...project,
      workspaceRoot: "/workspace/t3code",
      repositoryIdentity,
    } as EnvironmentProject;

    expect(
      resolveDraftProjectKeys({
        projects: [groupedProject, sibling],
        draftLogicalProjectKeys: new Set([repositoryIdentity.canonicalKey]),
        projectGroupingSettings: {
          sidebarProjectGroupingMode: "repository",
          sidebarProjectGroupingOverrides: {},
        },
      }),
    ).toEqual(
      new Set([
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
        scopedProjectKey(scopeProjectRef(sibling.environmentId, sibling.id)),
      ]),
    );
  });

  it("resolves a grouped project's mapped draft regardless of draft content", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com:t3tools/t3code",
      displayName: "t3code",
      name: "t3code",
      rootPath: "/workspace/t3code",
    };
    const sibling = {
      ...project,
      id: "project-nav-sibling",
      repositoryIdentity,
    } as EnvironmentProject;
    const draftId = "invested-draft-id";

    expect(
      resolveProjectDraftId({
        projectRef: scopeProjectRef(sibling.environmentId, sibling.id),
        projects: [{ ...project, repositoryIdentity } as EnvironmentProject, sibling],
        projectGroupingSettings: {
          sidebarProjectGroupingMode: "repository",
          sidebarProjectGroupingOverrides: {},
        },
        getDraftIdByLogicalProjectKey: (logicalProjectKey) =>
          logicalProjectKey === repositoryIdentity.canonicalKey ? draftId : null,
      }),
    ).toEqual(draftId);
  });

  it("ignores a stale logical-project draft mapping", () => {
    expect(
      resolveProjectDraftId({
        projectRef: scopeProjectRef(project.environmentId, project.id),
        projects: [project],
        projectGroupingSettings: {
          sidebarProjectGroupingMode: "repository",
          sidebarProjectGroupingOverrides: {},
        },
        getDraftIdByLogicalProjectKey: () => null,
      }),
    ).toBeNull();
  });

  it("searches threads and projects and preserves scoped draft identity", () => {
    const draftProjectKeys = new Set([
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
    ]);
    const results = buildNavigationCommandResults({
      query: "navigation",
      projects: [project],
      threads: [thread],
      draftProjectKeys,
    });

    expect(results).toContainEqual(
      expect.objectContaining({
        type: "project",
        title: "Navigation project",
        hasDraft: true,
        ref: { environmentId: "environment-nav", projectId: "project-nav" },
      }),
    );
  });

  it("matches thread branch names", () => {
    expect(
      buildNavigationCommandResults({ query: "feature/", projects: [project], threads: [thread] }),
    ).toMatchObject([{ type: "thread", title: "Fix command hotkeys" }]);
  });

  it("matches the worktree folder name but not its parent path", () => {
    const worktreeThread = { ...thread, worktreePath: "/home/dev/worktrees/latency-padding" };
    const search = (query: string) =>
      buildNavigationCommandResults({ query, projects: [project], threads: [worktreeThread] });
    expect(search("latency-padding")).toMatchObject([{ type: "thread" }]);
    expect(search("worktrees")).toEqual([]);
  });

  it("matches query words that are split across title and project", () => {
    expect(
      buildNavigationCommandResults({
        query: "hotkeys navigation fix",
        projects: [project],
        threads: [thread],
      }),
    ).toMatchObject([{ type: "thread", title: "Fix command hotkeys" }]);
  });

  it("matches threads by server-side message content", () => {
    expect(
      buildNavigationCommandResults({
        query: "latency padding",
        projects: [project],
        threads: [thread],
        contentSnippetByThreadKey: new Map([
          [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            "move the latency padding to frontends",
          ],
        ]),
      }),
    ).toMatchObject([{ type: "thread", title: "Fix command hotkeys" }]);
  });

  it("ranks an active project before an equal-score project without activity", () => {
    const inactiveProject = {
      ...project,
      id: "project-nav-inactive",
      title: project.title,
      workspaceRoot: "/workspace/navigation-inactive",
    } as EnvironmentProject;
    const projectResults = buildNavigationCommandResults({
      query: "Navigation project",
      projects: [inactiveProject, project],
      threads: [thread],
    }).filter((item) => item.type === "project");

    expect(projectResults.map((item) => item.ref.projectId)).toEqual([
      project.id,
      inactiveProject.id,
    ]);
  });

  it("excludes archived threads from recents and search", () => {
    const archivedThread = { ...thread, archivedAt: "2026-07-12T00:00:00.000Z" };
    expect(
      buildNavigationCommandResults({
        query: "hotkeys",
        projects: [project],
        threads: [archivedThread],
      }),
    ).toEqual([]);
  });

  it("excludes subagent threads but keeps forks", () => {
    const lineage = { rootThreadId: thread.id, parentThreadId: thread.id };
    const subagent = {
      ...thread,
      id: "thread-subagent",
      lineage: { ...lineage, relationshipToParent: "subagent" },
    } as EnvironmentThreadShell;
    const fork = {
      ...thread,
      id: "thread-fork",
      lineage: { ...lineage, relationshipToParent: "fork" },
    } as EnvironmentThreadShell;
    for (const query of ["", "hotkeys"]) {
      expect(
        buildNavigationCommandResults({
          query,
          projects: [project],
          threads: [thread, subagent, fork],
        }).map((item) => (item.type === "thread" ? item.thread.id : item.type)),
      ).toEqual(expect.arrayContaining(["thread-nav", "thread-fork"]));
      expect(
        buildNavigationCommandResults({ query, projects: [project], threads: [subagent] }).filter(
          (item) => item.type === "thread",
        ),
      ).toEqual([]);
    }
  });

  it("separates regular threads and bot threads across threads and bots scopes", () => {
    const botConfig: NonNullable<EnvironmentThreadShell["bot"]> = {
      instructions: "Coordinate tasks",
      subscription: { kind: "none" },
      watchedThreadIds: [],
      ignoredThreadIds: [],
    };
    const botThread = {
      ...thread,
      id: ThreadId.make("thread-bot"),
      title: "T3code bot",
      updatedAt: "2026-07-12T00:00:00.000Z",
      bot: botConfig,
    } as EnvironmentThreadShell;
    const olderBotThread = {
      ...botThread,
      id: ThreadId.make("thread-bot-older"),
      title: "Bonsai bot",
      updatedAt: "2026-07-10T12:00:00.000Z",
    } as EnvironmentThreadShell;
    const delegatedBot = {
      ...botThread,
      id: ThreadId.make("thread-bot-delegated"),
      title: "Delegated bot",
      delegatedFrom: { environmentId: "env-remote", threadId: "remote-1" },
    } as unknown as EnvironmentThreadShell;

    const threadsScopeRecents = buildNavigationCommandResults({
      query: "",
      scope: "threads",
      projects: [project],
      threads: [thread, botThread, olderBotThread, delegatedBot],
    });
    expect(
      threadsScopeRecents.map((item) => (item.type === "thread" ? item.thread.id : item.type)),
    ).toEqual(["thread-bot-delegated", "thread-nav"]);

    const botsScopeRecents = buildNavigationCommandResults({
      query: "",
      scope: "bots",
      projects: [project],
      threads: [thread, botThread, olderBotThread, delegatedBot],
    });
    expect(
      botsScopeRecents.map((item) => (item.type === "thread" ? item.thread.id : item.type)),
    ).toEqual(["thread-bot", "thread-bot-older"]);

    const botsScopeSearch = buildNavigationCommandResults({
      query: "Navigation",
      scope: "bots",
      projects: [project],
      threads: [thread, botThread, olderBotThread],
    });
    expect(botsScopeSearch.every((item) => item.type === "thread")).toBe(true);
    expect(
      botsScopeSearch.map((item) => (item.type === "thread" ? item.thread.id : item.type)),
    ).toEqual(["thread-bot", "thread-bot-older"]);

    const threadsScopeSearch = buildNavigationCommandResults({
      query: "bot",
      scope: "threads",
      projects: [project],
      threads: [thread, botThread, olderBotThread],
    });
    expect(threadsScopeSearch).toEqual([]);
  });

  it("matches FTS5 content snippets only within the active scope", () => {
    const botThread = {
      ...thread,
      id: ThreadId.make("thread-bot"),
      title: "T3code bot",
      bot: {
        instructions: "Coordinate tasks",
        subscription: { kind: "none" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
      },
    } as EnvironmentThreadShell;
    const contentSnippetByThreadKey = new Map([
      [
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
        "needle in regular thread",
      ],
      [
        threadSearchMatchKey({ environmentId: botThread.environmentId, threadId: botThread.id }),
        "needle in bot thread",
      ],
    ]);

    expect(
      buildNavigationCommandResults({
        query: "needle",
        scope: "threads",
        projects: [project],
        threads: [thread, botThread],
        contentSnippetByThreadKey,
      }),
    ).toMatchObject([{ type: "thread", title: "Fix command hotkeys" }]);

    expect(
      buildNavigationCommandResults({
        query: "needle",
        scope: "bots",
        projects: [project],
        threads: [thread, botThread],
        contentSnippetByThreadKey,
      }),
    ).toMatchObject([{ type: "thread", title: "T3code bot" }]);
  });
});

describe("resolveNavigationScopeArrowKey", () => {
  it("switches immediately when the query is empty", () => {
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowRight",
        scope: "threads",
        queryLength: 0,
        selectionStart: 0,
        selectionEnd: 0,
      }),
    ).toEqual({ handled: true, nextScope: "bots" });
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowLeft",
        scope: "bots",
        queryLength: 0,
        selectionStart: 0,
        selectionEnd: 0,
      }),
    ).toEqual({ handled: true, nextScope: "threads" });
  });

  it("preserves caret movement inside text and switches at query boundaries", () => {
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowRight",
        scope: "threads",
        queryLength: 4,
        selectionStart: 2,
        selectionEnd: 2,
      }),
    ).toEqual({ handled: false, nextScope: "threads" });
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowLeft",
        scope: "bots",
        queryLength: 4,
        selectionStart: 0,
        selectionEnd: 4,
      }),
    ).toEqual({ handled: false, nextScope: "bots" });
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowRight",
        scope: "threads",
        queryLength: 4,
        selectionStart: 4,
        selectionEnd: 4,
      }),
    ).toEqual({ handled: true, nextScope: "bots" });
    expect(
      resolveNavigationScopeArrowKey({
        key: "ArrowLeft",
        scope: "bots",
        queryLength: 4,
        selectionStart: 0,
        selectionEnd: 0,
      }),
    ).toEqual({ handled: true, nextScope: "threads" });
  });
});

describe("navigation command scope storage", () => {
  it("defaults invalid values to threads and tolerates missing/throwing storage", () => {
    expect(parseNavigationCommandScope("bots")).toBe("bots");
    expect(parseNavigationCommandScope("threads")).toBe("threads");
    expect(parseNavigationCommandScope("unknown")).toBe("threads");
    expect(parseNavigationCommandScope(null)).toBe("threads");
    expect(NAVIGATION_COMMAND_SCOPE_STORAGE_KEY).toContain("navigation-command-scope");
    expect(readNavigationCommandScope()).toBe("threads");
    expect(() => writeNavigationCommandScope("bots")).not.toThrow();
  });
});
