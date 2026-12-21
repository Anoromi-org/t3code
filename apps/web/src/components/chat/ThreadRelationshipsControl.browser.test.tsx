import "~/index.css";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadFamily } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  threadTitlesLookup: "settled" as "settled" | "pending" | "failed",
  archivedThreads: [] as unknown[],
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : atom === state.familyQuery || state.threadTitlesLookup === "settled"
        ? {
            data: atom === state.familyQuery ? state.family : state.threadTitles,
            isSuccess: true,
            isPending: false,
            error: null,
          }
        : {
            data: null,
            isSuccess: false,
            isPending: state.threadTitlesLookup === "pending",
            error: state.threadTitlesLookup === "failed" ? "Lookup failed" : null,
          }) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadShellSelector: ((
    ref: { environmentId: EnvironmentId; threadId: ThreadId } | null,
    select: (shell: { title: string } | null) => unknown,
  ) =>
    select(
      ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null,
    )) as never,
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
  useSubagentChildShellsComplete: () => false,
  useThreadHasSubagents: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironmentLabel: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment ? "Linked machine" : null) as never,
  useEnvironmentConnected: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment) as never,
  useEnvironmentProvidersIgnoringCheckedAt: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.threadTitlesLookup = "settled";
  state.archivedThreads = [];
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([["merge", "Could not merge back"]])(
  "clears the previous %s error after a successful retry",
  async (action, title) => {
    setup();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={threadId}
          showLineage
          showSideChats
        />
      </ToastProvider>,
      { router: "/environment/fork" },
    );

    const runAction = async () => {
      if (action === "merge") {
        await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
      } else {
        await screen.getByRole("button", { name: "More thread actions" }).click();
        await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
      }
    };

    await runAction();
    await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");

    state.commandSucceeds = true;
    await runAction();

    await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe(
        action === "merge" ? "/environment/source" : "/environment/fork",
      );
    });
    if (action === "disconnect") {
      await expect
        .element(screen.getByRole("button", { name: "More thread actions" }))
        .toBeEnabled();
    }
  },
);

it("waits for the title lookup before showing a transfer whose thread has no shell", async () => {
  setup();
  const deletedSideChat = "deleted-side-chat";
  state.projection = {
    ...(state.projection as object),
    contextTransfers: [
      {
        sourceThreadId: threadId,
        targetThreadId: ThreadId.make(deletedSideChat),
        status: "completed",
      },
    ],
  };
  const panel = (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />
  );

  state.threadTitlesLookup = "pending";
  const pending = await render(panel);
  await expect.element(pending.getByText("source", { exact: true })).toBeVisible();
  expect(pending.container.textContent).not.toContain(deletedSideChat);
  await pending[Symbol.asyncDispose]();

  state.threadTitlesLookup = "failed";
  await using failed = await render(panel);
  await expect.element(failed.getByText(deletedSideChat, { exact: true })).toBeVisible();
});

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("lays a right-to-left parent thread title out right to left", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  const title = screen.getByText(parentTitle, { exact: true });
  await expect.element(title).toBeVisible();
  expect(title.element().getAttribute("dir")).toBe("rtl");
});

it("lays a right-to-left title out right to left in the Lineage row tooltip", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  await screen.getByText(parentTitle, { exact: true }).hover();
  const tooltipTitle = page.getByText(parentTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(page.getByText(parentTitle, { exact: true }).all()).toHaveLength(2);
  });
  await expect.element(tooltipTitle).toBeVisible();
  expect(tooltipTitle.element().closest("button")).toBeNull();
  expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
});

it("shows a queued follow-up to a linked-environment thread in that thread's one row", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const remoteChild = {
    environmentId: EnvironmentId.make("linked"),
    threadId: ThreadId.make("remote-thread"),
    label: "Linked machine",
  };
  const task = (id: string, status: string, startedAt: string, completedAt: string | null) => ({
    id: NodeId.make(id),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "claudeAgent",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    remoteChild,
    nativeTaskRef: null,
    prompt: id,
    title: "Remote work",
    model: null,
    status,
    result: null,
    startedAt: DateTime.makeUnsafe(startedAt),
    completedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
    updatedAt: DateTime.makeUnsafe(startedAt),
  });
  state.remoteShells.set("linked/remote-thread", { title: "Remote work" });
  state.projection = {
    ...projection,
    subagents: [
      task("delegate", "completed", "2026-12-17T12:45:00.000Z", "2026-12-17T13:10:59.000Z"),
      task("follow-up-1", "running", "2026-12-17T13:11:37.000Z", null),
      task("follow-up-2", "pending", "2026-12-17T13:15:09.000Z", null),
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("Lineage · 1 running")).toBeVisible();
  // Previous agents stays collapsed, so every visible row is in the active group.
  expect(screen.getByRole("button", { name: /Remote work/ }).all()).toHaveLength(1);
});

it("formats subagent tooltip previews as plain text and hides completion placeholders", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const completed = (id: string, title: string, result: string) => ({
    id: NodeId.make(id),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(id),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status: "completed",
    result,
    startedAt: null,
    completedAt: projection.thread.updatedAt,
    updatedAt: projection.thread.updatedAt,
  });
  state.projection = {
    ...projection,
    subagents: [
      completed("md-child", "Markdown child", "## Heading\n**Result:** fixed `src/*.ts`"),
      completed("placeholder-child", "Placeholder child", "Child task ended with status completed"),
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();

  const waitForTooltip = async (title: string) => {
    let text = "";
    await vi.waitFor(() => {
      const popup = document.querySelector("[data-slot='tooltip-popup']");
      expect(popup?.textContent).toContain(title);
      text = popup?.textContent ?? "";
    });
    return text;
  };

  await screen.getByRole("button", { name: /Markdown child/ }).hover();
  const markdownTooltip = await waitForTooltip("Markdown child");
  expect(markdownTooltip).toContain("Heading Result: fixed src/*.ts");
  expect(markdownTooltip).not.toContain("## Heading");
  expect(markdownTooltip).not.toContain("**Result:**");

  await screen.getByRole("button", { name: /Placeholder child/ }).hover();
  const placeholderTooltip = await waitForTooltip("Placeholder child");
  expect(placeholderTooltip).not.toContain("Child task ended with status completed");
});

it("shows a bot's active watched threads up front, old ones under Previous agents, and avoids duplicating real subagents", async () => {
  setup();
  const baseProjection = makeThreadProjectionFixture();
  const envId = EnvironmentId.make("local");
  const botId = baseProjection.thread.id;
  const activeWatchedId = ThreadId.make("watched-running");
  const waitingWatchedId = ThreadId.make("watched-approval");
  const completedWatchedId = ThreadId.make("watched-completed");
  const unwatchedPreviousId = ThreadId.make("watched-unwatched");
  const realSubagentId = ThreadId.make("real-subagent");

  const makeWatchedShell = (
    id: ThreadId,
    title: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    ...baseProjection.thread,
    id,
    title,
    status: "completed",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunId: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: baseProjection.thread.updatedAt,
    pendingRuntimeRequest: null,
    archivedAt: null,
    settledOverride: null,
    deletedAt: null,
    ...overrides,
  });

  state.projection = {
    ...baseProjection,
    thread: {
      ...baseProjection.thread,
      bot: {
        instructions: "Manage releases.",
        subscription: { kind: "none" as const },
        watchedThreadIds: [activeWatchedId, waitingWatchedId, completedWatchedId, realSubagentId],
        ignoredThreadIds: [],
        previousWatchedThreadIds: [unwatchedPreviousId],
      },
    },
    subagents: [
      {
        id: NodeId.make("subagent-real"),
        threadId: botId,
        runId: null,
        parentNodeId: NodeId.make("parent-node"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: baseProjection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: realSubagentId,
        nativeTaskRef: null,
        prompt: "Check changelog",
        title: "Real subagent",
        model: null,
        status: "running",
        result: null,
        startedAt: baseProjection.thread.updatedAt,
        completedAt: null,
        updatedAt: baseProjection.thread.updatedAt,
      },
    ],
  };

  state.relatedShells = [
    makeWatchedShell(activeWatchedId, "Build release artifacts", {
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: baseProjection.thread.updatedAt,
    }),
    makeWatchedShell(waitingWatchedId, "Deploy approval thread", {
      status: "completed",
      pendingRuntimeRequest: {
        id: "req-approval",
        kind: "command",
        createdAt: baseProjection.thread.updatedAt,
      },
    }),
    makeWatchedShell(completedWatchedId, "Finished watched thread", {
      status: "completed",
    }),
    makeWatchedShell(unwatchedPreviousId, "Previously watched thread", {
      status: "completed",
    }),
    makeWatchedShell(realSubagentId, "Real subagent", {
      status: "running",
      activityRunStatus: "running",
      lineage: {
        parentThreadId: botId,
        relationshipToParent: "subagent",
        rootThreadId: botId,
      },
    }),
  ];

  await using screen = await render(
    <ThreadRelationshipsPanel environmentId={envId} threadId={botId} showLineage showSideChats />,
  );

  // Active watched threads and the real subagent are shown up front (not duplicated).
  await expect
    .element(screen.getByRole("button", { name: /Build release artifacts/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Deploy approval thread/ }))
    .toBeVisible();
  expect(screen.getByText("Real subagent", { exact: true }).elements()).toHaveLength(1);

  // Completed and unwatched threads stay collapsed under Previous agents until expanded.
  await expect
    .element(screen.getByRole("button", { name: /Finished watched thread/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Previously watched thread/ }))
    .not.toBeInTheDocument();

  // Clicking an active watched thread opens it in the bot's right panel as a thread tab.
  const activeButton = screen.getByRole("button", { name: /Build release artifacts/ });
  await activeButton.click();
  const panelRef = scopeThreadRef(envId, botId);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef),
  ).toMatchObject({
    isOpen: true,
    activeSurfaceId: `thread:${activeWatchedId}`,
    surfaces: [{ kind: "thread", threadId: activeWatchedId }],
  });

  // Expanding Previous agents reveals both completed watched threads and unwatched history.
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await expect
    .element(screen.getByRole("button", { name: /Finished watched thread/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Previously watched thread/ }))
    .toBeVisible();
});

it("keeps watched threads and subagents with completion-holding background work active and moves them to Previous agents once cleared", async () => {
  setup();
  const baseProjection = makeThreadProjectionFixture();
  const envId = EnvironmentId.make("local");
  const botId = baseProjection.thread.id;
  const watchedWithSubagentsId = ThreadId.make("watched-subagents");
  const watchedWithDaemonId = ThreadId.make("watched-daemon");
  const watchedSettledId = ThreadId.make("watched-settled");
  const watchedBlockedWaitId = ThreadId.make("watched-blocked-wait");
  const nestedSubagentId = ThreadId.make("subagent-with-nested");

  const makeShell = (id: ThreadId, title: string, overrides: Record<string, unknown> = {}) => ({
    ...baseProjection.thread,
    id,
    title,
    status: "completed",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunId: "run-1",
    latestRunStartedAt: baseProjection.thread.updatedAt,
    latestRunCompletedAt: baseProjection.thread.updatedAt,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    archivedAt: null,
    settledOverride: null,
    deletedAt: null,
    ...overrides,
  });

  state.projection = {
    ...baseProjection,
    thread: {
      ...baseProjection.thread,
      bot: {
        instructions: "Coordinate relays.",
        subscription: { kind: "none" as const },
        watchedThreadIds: [
          watchedWithSubagentsId,
          watchedWithDaemonId,
          watchedSettledId,
          watchedBlockedWaitId,
        ],
        ignoredThreadIds: [],
        previousWatchedThreadIds: [],
      },
    },
    subagents: [
      {
        id: NodeId.make("subagent-nested"),
        threadId: botId,
        runId: null,
        parentNodeId: NodeId.make("parent-node"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: baseProjection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: nestedSubagentId,
        nativeTaskRef: null,
        prompt: "Coordinate workers",
        title: "Coordinator subagent",
        model: null,
        status: "completed",
        result: "Workers launched",
        startedAt: baseProjection.thread.updatedAt,
        completedAt: baseProjection.thread.updatedAt,
        updatedAt: baseProjection.thread.updatedAt,
      },
    ],
  };

  state.relatedShells = [
    makeShell(watchedWithSubagentsId, "Relay with 7 workers", {
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "worker-1", kind: "subagent" }],
    }),
    makeShell(watchedWithDaemonId, "Dev server thread", {
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "dev-cmd", kind: "command" }],
    }),
    makeShell(watchedSettledId, "Settled relay thread", {
      status: "completed",
      settledOverride: "settled",
      pendingBackgroundTasks: [{ taskId: "worker-settled", kind: "subagent" }],
    }),
    makeShell(watchedBlockedWaitId, "Thread waiting on child", {
      status: "running",
      activityRunStatus: "running",
      blockedOnThreadWait: true,
    }),
    makeShell(nestedSubagentId, "Coordinator subagent", {
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "nested-worker", kind: "subagent" }],
      lineage: {
        parentThreadId: botId,
        relationshipToParent: "subagent",
        rootThreadId: botId,
      },
    }),
  ];

  const panel = (
    <ThreadRelationshipsPanel environmentId={envId} threadId={botId} showLineage showSideChats />
  );
  const first = await render(panel);

  // Watched thread with running subagent, thread blocked on wait, and subagent with nested
  // background work all stay up front with Waiting status (not collapsed into Previous agents).
  await expect
    .element(first.getByRole("button", { name: /Relay with 7 workers.*Waiting/ }))
    .toBeVisible();
  await expect
    .element(first.getByRole("button", { name: /Thread waiting on child.*Waiting/ }))
    .toBeVisible();
  await expect
    .element(first.getByRole("button", { name: /Coordinator subagent.*Waiting/ }))
    .toBeVisible();

  // Non-holding daemon tasks and settled threads stay collapsed under Previous agents.
  await expect
    .element(first.getByRole("button", { name: /Dev server thread/ }))
    .not.toBeInTheDocument();
  await expect
    .element(first.getByRole("button", { name: /Settled relay thread/ }))
    .not.toBeInTheDocument();
  await expect.element(first.getByRole("button", { name: /Previous agents\s*2/ })).toBeVisible();

  await first[Symbol.asyncDispose]();

  // Once background work finishes, both rows move cleanly into Previous agents.
  state.relatedShells = [
    makeShell(watchedWithSubagentsId, "Relay with 7 workers", {
      status: "completed",
      pendingBackgroundTasks: [],
    }),
    makeShell(watchedWithDaemonId, "Dev server thread", {
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "dev-cmd", kind: "command" }],
    }),
    makeShell(watchedSettledId, "Settled relay thread", {
      status: "completed",
      settledOverride: "settled",
      pendingBackgroundTasks: [{ taskId: "worker-settled", kind: "subagent" }],
    }),
    makeShell(watchedBlockedWaitId, "Thread waiting on child", {
      status: "completed",
      activityRunStatus: null,
      blockedOnThreadWait: false,
    }),
    makeShell(nestedSubagentId, "Coordinator subagent", {
      status: "completed",
      pendingBackgroundTasks: [],
      lineage: {
        parentThreadId: botId,
        relationshipToParent: "subagent",
        rootThreadId: botId,
      },
    }),
  ];

  await using cleared = await render(panel);
  await expect
    .element(cleared.getByRole("button", { name: /Relay with 7 workers/ }))
    .not.toBeInTheDocument();
  await expect
    .element(cleared.getByRole("button", { name: /Coordinator subagent/ }))
    .not.toBeInTheDocument();
  await expect.element(cleared.getByRole("button", { name: /Previous agents\s*5/ })).toBeVisible();

  await cleared.getByRole("button", { name: /Previous agents/ }).click();
  await expect.element(cleared.getByRole("button", { name: /Relay with 7 workers/ })).toBeVisible();
  await expect.element(cleared.getByRole("button", { name: /Coordinator subagent/ })).toBeVisible();
});
