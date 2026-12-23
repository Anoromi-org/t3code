import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as BotWatchReactor from "./BotWatchReactor.ts";
import {
  collapseTurnFinishedUnderPendingRequest,
  extractBotWatchEntries,
  formatBotWatchWake,
  mergeBotWatchEntries,
} from "./botWatchWake.ts";
import { formatBotTurnContext } from "./botInstructions.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId } from "@t3tools/contracts/baseSchemas";

const NOW = DateTime.makeUnsafe("2026-12-09T08:00:00.000Z");
const PROJECT_A = ProjectId.make("project-a");
const PROJECT_B = ProjectId.make("project-b");
const PROVIDER_INSTANCE = ProviderInstanceId.make("codex-default");

function makeThread(
  id: ThreadId,
  projectId: ProjectId,
  title: string,
  bot?: OrchestrationV2ThreadBotConfig,
): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title,
    providerInstanceId: PROVIDER_INSTANCE,
    modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    pullRequests: [],
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...(bot === undefined ? {} : { bot }),
  };
}

function makeThreadShell(
  thread: OrchestrationV2AppThread,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    createdBy: thread.createdBy,
    creationSource: thread.creationSource,
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    lineage: thread.lineage,
    forkedFrom: thread.forkedFrom,
    activeProviderThreadId: thread.activeProviderThreadId,
    latestRunId: null,
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    archivedAt: thread.archivedAt,
    deletedAt: thread.deletedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    ...(thread.bot === undefined ? {} : { bot: thread.bot }),
    ...overrides,
  };
}

function runScenario(input: {
  readonly threads: ReadonlyArray<OrchestrationV2AppThread>;
  readonly shells?: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly readyQueuedThreadIds?: ReadonlySet<ThreadId>;
  readonly event?: OrchestrationV2DomainEvent;
  readonly events?: ReadonlyArray<OrchestrationV2DomainEvent>;
}) {
  return Effect.gen(function* () {
    const dispatched = yield* Ref.make<Array<OrchestrationV2Command>>([]);
    const threadMap = new Map(input.threads.map((thread) => [thread.id, thread] as const));
    const bots = input.threads.filter((thread) => thread.bot !== undefined);
    const events = input.events ?? (input.event === undefined ? [] : [input.event]);

    const layer = BotWatchReactor.layer.pipe(
      Layer.provide(
        Layer.succeed(Orchestrator.OrchestratorV2, {
          dispatch: (command: OrchestrationV2Command) =>
            Ref.update(dispatched, (list) => [...list, command]).pipe(
              Effect.as({ sequence: 1 } as never),
            ),
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
      ),
      Layer.provide(
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThread: (threadId: ThreadId) => Effect.succeed(threadMap.get(threadId) ?? null),
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(input.shells?.get(threadId) ?? null),
          canStartQueuedRun: (threadId: ThreadId) =>
            Effect.succeed(input.readyQueuedThreadIds?.has(threadId) ?? false),
          listBotThreads: () => Effect.succeed(bots),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      ),
    );

    yield* BotWatchReactor.BotWatchReactor.pipe(
      Effect.flatMap((reactor) =>
        Effect.forEach(events, (event) => reactor.handle(event), { discard: true }),
      ),
      Effect.provide(layer),
    );
    return yield* Ref.get(dispatched);
  });
}

describe("BotWatchReactor", () => {
  it.effect("wakes subscribed bot on run completion with quiet monitor notification", () =>
    Effect.gen(function* () {
      const botId = ThreadId.make("bot-release");
      const workerId = ThreadId.make("worker-1");
      const dispatched = yield* runScenario({
        threads: [
          makeThread(botId, PROJECT_A, "Release Bot", {
            instructions: "Manage releases.",
            subscription: { kind: "projects", projectIds: [PROJECT_A] },
            watchedThreadIds: [],
            ignoredThreadIds: [],
          }),
          makeThread(workerId, PROJECT_A, "fix-sqlite-lock"),
        ],
        event: {
          id: EventId.make("evt-1"),
          type: "run.updated",
          threadId: workerId,
          runId: RunId.make("run-1"),
          occurredAt: NOW,
          payload: {
            id: RunId.make("run-1"),
            threadId: workerId,
            ordinal: 1,
            userMessageId: MessageId.make("msg-1"),
            rootNodeId: NodeId.make("node-1"),
            activeAttemptId: null,
            providerInstanceId: PROVIDER_INSTANCE,
            providerThreadId: null,
            modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
            status: "completed",
            checkpointId: null,
            contextHandoffId: null,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
          },
        },
      });

      assert.equal(dispatched.length, 1);
      const wake = dispatched[0]!;
      assert.equal(wake.type, "message.dispatch");
      if (wake.type === "message.dispatch") {
        assert.equal(wake.threadId, botId);
        assert.equal(wake.notification?.source.kind, "monitor");
        assert.equal(wake.notification?.outcome, "updated");
        assert.include(wake.text, "fix-sqlite-lock");
        assert.include(wake.text, "t3_bot_watchlist");
      }
    }),
  );

  it.effect("skips ignored threads and wakes explicitly watched threads across projects", () =>
    Effect.gen(function* () {
      const botIgnoredId = ThreadId.make("bot-ignored");
      const botWatchedId = ThreadId.make("bot-watched");
      const workerId = ThreadId.make("worker-2");
      const dispatched = yield* runScenario({
        threads: [
          makeThread(botIgnoredId, PROJECT_A, "Ignored Bot", {
            instructions: "",
            subscription: { kind: "all_projects" },
            watchedThreadIds: [],
            ignoredThreadIds: [workerId],
          }),
          makeThread(botWatchedId, PROJECT_A, "Manual Watch Bot", {
            instructions: "",
            subscription: { kind: "none" },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          makeThread(workerId, PROJECT_B, "corkdiff-focus"),
        ],
        event: {
          id: EventId.make("evt-2"),
          type: "runtime-request.updated",
          threadId: workerId,
          nodeId: NodeId.make("node-req"),
          occurredAt: NOW,
          payload: {
            id: RuntimeRequestId.make("req-1"),
            nodeId: NodeId.make("node-req"),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: NOW,
            resolvedAt: null,
          },
        },
      });

      assert.equal(dispatched.length, 1);
      const wake = dispatched[0]!;
      assert.equal(wake.type, "message.dispatch");
      if (wake.type === "message.dispatch") {
        assert.equal(wake.threadId, botWatchedId);
        assert.include(wake.text, "t3_pending_request");
        assert.include(wake.text, "waiting list");
      }
    }),
  );

  it.effect(
    "does not copy bot config onto subagent children and never wakes legacy subagent threads with bot config",
    () =>
      Effect.gen(function* () {
        const botId = ThreadId.make("bot-bonsai");
        const subagentId = ThreadId.make("subagent-linear");
        const legacySubagentId = ThreadId.make("subagent-legacy-bot");
        const workerId = ThreadId.make("worker-api");
        const parentBot = makeThread(botId, PROJECT_A, "Bonsai bot", {
          instructions: "Manage Bonsai.",
          subscription: { kind: "projects", projectIds: [PROJECT_A] },
          watchedThreadIds: [workerId],
          ignoredThreadIds: [],
        });

        const freshChild = makeSubagentChildThread({
          parentThread: parentBot,
          childThreadId: subagentId,
          parentNodeId: NodeId.make("node-task"),
          activeProviderThreadId: null,
          providerInstanceId: PROVIDER_INSTANCE,
          modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
          title: "Mark active draft Linear tickets In Progress",
          now: NOW,
          createdBy: "agent",
          creationSource: "mcp",
        });
        assert.isUndefined(freshChild.bot);

        const legacyDamagedSubagent: OrchestrationV2AppThread = {
          ...freshChild,
          id: legacySubagentId,
          bot: parentBot.bot,
        };

        const dispatched = yield* runScenario({
          threads: [
            parentBot,
            freshChild,
            legacyDamagedSubagent,
            makeThread(workerId, PROJECT_A, "Check API v1 Knowledge Usage"),
          ],
          event: {
            id: EventId.make("evt-3"),
            type: "run.updated",
            threadId: workerId,
            runId: RunId.make("run-3"),
            occurredAt: NOW,
            payload: {
              id: RunId.make("run-3"),
              threadId: workerId,
              ordinal: 1,
              userMessageId: MessageId.make("msg-3"),
              rootNodeId: NodeId.make("node-3"),
              activeAttemptId: null,
              providerInstanceId: PROVIDER_INSTANCE,
              providerThreadId: null,
              modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
              status: "completed",
              checkpointId: null,
              contextHandoffId: null,
              requestedAt: NOW,
              startedAt: NOW,
              completedAt: NOW,
            },
          },
        });

        assert.equal(dispatched.length, 1);
        const wake = dispatched[0]!;
        assert.equal(wake.type, "message.dispatch");
        if (wake.type === "message.dispatch") {
          assert.equal(wake.threadId, botId);
        }
      }),
  );

  it.effect("does not wake a bot when thread.bot-updated fires (such as unpinning)", () =>
    Effect.gen(function* () {
      const botId = ThreadId.make("bot-unpin-quiet");
      const botThread = makeThread(botId, PROJECT_A, "Release Bot", {
        instructions: "Manage releases.",
        subscription: { kind: "all_projects" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
      });

      const dispatched = yield* runScenario({
        threads: [botThread],
        event: {
          id: EventId.make("evt-bot-updated"),
          type: "thread.bot-updated",
          threadId: botId,
          occurredAt: NOW,
          payload: botThread,
        },
      });

      assert.equal(dispatched.length, 0);
    }),
  );

  it.effect(
    "skips subscribed project-scope wakes when another active bot already watches the thread",
    () =>
      Effect.gen(function* () {
        const manualBotId = ThreadId.make("bot-experiments");
        const projectBotId = ThreadId.make("bot-bonsai");
        const allProjectsBotId = ThreadId.make("bot-all");
        const workerId = ThreadId.make("worker-exp-1");
        const dispatched = yield* runScenario({
          threads: [
            makeThread(manualBotId, PROJECT_A, "Bonsai experiments", {
              instructions: "Run isolated experiments.",
              subscription: { kind: "none" },
              watchedThreadIds: [workerId],
              ignoredThreadIds: [],
            }),
            makeThread(projectBotId, PROJECT_A, "Bonsai bot", {
              instructions: "Manage Bonsai.",
              subscription: { kind: "projects", projectIds: [PROJECT_A] },
              watchedThreadIds: [],
              ignoredThreadIds: [],
            }),
            makeThread(allProjectsBotId, PROJECT_B, "Global bot", {
              instructions: "Watch everything.",
              subscription: { kind: "all_projects" },
              watchedThreadIds: [],
              ignoredThreadIds: [],
            }),
            makeThread(workerId, PROJECT_A, "Experiment run 1"),
          ],
          event: {
            id: EventId.make("evt-owned"),
            type: "run.updated",
            threadId: workerId,
            runId: RunId.make("run-owned"),
            occurredAt: NOW,
            payload: {
              id: RunId.make("run-owned"),
              threadId: workerId,
              ordinal: 1,
              userMessageId: MessageId.make("msg-owned"),
              rootNodeId: NodeId.make("node-owned"),
              activeAttemptId: null,
              providerInstanceId: PROVIDER_INSTANCE,
              providerThreadId: null,
              modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
              status: "completed",
              checkpointId: null,
              contextHandoffId: null,
              requestedAt: NOW,
              startedAt: NOW,
              completedAt: NOW,
            },
          },
        });

        assert.equal(dispatched.length, 1);
        const wake = dispatched[0]!;
        assert.equal(wake.type, "message.dispatch");
        if (wake.type === "message.dispatch") {
          assert.equal(wake.threadId, manualBotId);
        }
      }),
  );

  it.effect("still wakes all bots that explicitly co-watch the same thread", () =>
    Effect.gen(function* () {
      const botAId = ThreadId.make("bot-a");
      const botBId = ThreadId.make("bot-b");
      const workerId = ThreadId.make("worker-cowatch");
      const dispatched = yield* runScenario({
        threads: [
          makeThread(botAId, PROJECT_A, "Bot A", {
            instructions: "",
            subscription: { kind: "none" },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          makeThread(botBId, PROJECT_A, "Bot B", {
            instructions: "",
            subscription: { kind: "projects", projectIds: [PROJECT_A] },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          makeThread(workerId, PROJECT_A, "Shared worker"),
        ],
        event: {
          id: EventId.make("evt-cowatch"),
          type: "run.updated",
          threadId: workerId,
          runId: RunId.make("run-cowatch"),
          occurredAt: NOW,
          payload: {
            id: RunId.make("run-cowatch"),
            threadId: workerId,
            ordinal: 1,
            userMessageId: MessageId.make("msg-cowatch"),
            rootNodeId: NodeId.make("node-cowatch"),
            activeAttemptId: null,
            providerInstanceId: PROVIDER_INSTANCE,
            providerThreadId: null,
            modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
            status: "completed",
            checkpointId: null,
            contextHandoffId: null,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
          },
        },
      });

      assert.deepEqual(
        dispatched.map((cmd) => (cmd.type === "message.dispatch" ? cmd.threadId : null)),
        [botAId, botBId],
      );
    }),
  );

  it.effect(
    "does not let archived, deleted, or ineligible bot threads block subscribed project wakes",
    () =>
      Effect.gen(function* () {
        const archivedBotId = ThreadId.make("bot-archived");
        const deletedBotId = ThreadId.make("bot-deleted");
        const legacySubagentBotId = ThreadId.make("bot-subagent");
        const activeProjectBotId = ThreadId.make("bot-project-active");
        const workerId = ThreadId.make("worker-unowned");

        const archivedBot: OrchestrationV2AppThread = {
          ...makeThread(archivedBotId, PROJECT_A, "Archived Bot", {
            instructions: "",
            subscription: { kind: "none" },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          archivedAt: NOW,
        };
        const deletedBot: OrchestrationV2AppThread = {
          ...makeThread(deletedBotId, PROJECT_A, "Deleted Bot", {
            instructions: "",
            subscription: { kind: "none" },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          deletedAt: NOW,
        };
        const legacySubagentBot: OrchestrationV2AppThread = {
          ...makeThread(legacySubagentBotId, PROJECT_A, "Legacy Subagent Bot", {
            instructions: "",
            subscription: { kind: "none" },
            watchedThreadIds: [workerId],
            ignoredThreadIds: [],
          }),
          lineage: {
            parentThreadId: activeProjectBotId,
            relationshipToParent: "subagent",
            rootThreadId: activeProjectBotId,
          },
        };
        const activeProjectBot = makeThread(activeProjectBotId, PROJECT_A, "Active Project Bot", {
          instructions: "",
          subscription: { kind: "projects", projectIds: [PROJECT_A] },
          watchedThreadIds: [],
          ignoredThreadIds: [],
        });

        const dispatched = yield* runScenario({
          threads: [
            archivedBot,
            deletedBot,
            legacySubagentBot,
            activeProjectBot,
            makeThread(workerId, PROJECT_A, "Orphaned worker"),
          ],
          event: {
            id: EventId.make("evt-unblocked"),
            type: "run.updated",
            threadId: workerId,
            runId: RunId.make("run-unblocked"),
            occurredAt: NOW,
            payload: {
              id: RunId.make("run-unblocked"),
              threadId: workerId,
              ordinal: 1,
              userMessageId: MessageId.make("msg-unblocked"),
              rootNodeId: NodeId.make("node-unblocked"),
              activeAttemptId: null,
              providerInstanceId: PROVIDER_INSTANCE,
              providerThreadId: null,
              modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
              status: "completed",
              checkpointId: null,
              contextHandoffId: null,
              requestedAt: NOW,
              startedAt: NOW,
              completedAt: NOW,
            },
          },
        });

        assert.equal(dispatched.length, 1);
        const wake = dispatched[0]!;
        assert.equal(wake.type, "message.dispatch");
        if (wake.type === "message.dispatch") {
          assert.equal(wake.threadId, activeProjectBotId);
        }
      }),
  );

  it.effect(
    "dispatches at most one bounded follow-up when a bot finishes without resolving a watched thread's pending request",
    () =>
      Effect.gen(function* () {
        const botId = ThreadId.make("bot-bonsai");
        const workerId = ThreadId.make("worker-blocked");
        const reqId = RuntimeRequestId.make("req-ask-1");
        const askedAt = DateTime.makeUnsafe("2026-12-09T07:55:00.000Z");
        const runStart = DateTime.makeUnsafe("2026-12-09T07:56:00.000Z");
        const runEnd = DateTime.makeUnsafe("2026-12-09T07:57:00.000Z");

        const botThread = makeThread(botId, PROJECT_A, "Bonsai bot", {
          instructions: "Manage Bonsai.",
          subscription: { kind: "none" },
          watchedThreadIds: [workerId],
          ignoredThreadIds: [],
        });
        const workerThread = makeThread(workerId, PROJECT_A, "Migrate auth");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [botId, makeThreadShell(botThread, { status: "completed", activeRunId: null })],
          [
            workerId,
            makeThreadShell(workerThread, {
              status: "waiting",
              pendingRuntimeRequest: {
                id: reqId,
                kind: "user_input",
                createdAt: askedAt,
              },
            }),
          ],
        ]);

        const completedEvent = (
          runId: string,
          userMessageId: string,
        ): OrchestrationV2DomainEvent => ({
          id: EventId.make(`evt-${runId}`),
          type: "run.updated",
          threadId: botId,
          runId: RunId.make(runId),
          occurredAt: runEnd,
          payload: {
            id: RunId.make(runId),
            threadId: botId,
            ordinal: 1,
            userMessageId: MessageId.make(userMessageId),
            rootNodeId: NodeId.make(`node-${runId}`),
            activeAttemptId: null,
            providerInstanceId: PROVIDER_INSTANCE,
            providerThreadId: null,
            modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
            status: "completed",
            checkpointId: null,
            contextHandoffId: null,
            requestedAt: runStart,
            startedAt: runStart,
            completedAt: runEnd,
          },
        });

        // Two completed bot runs in one reactor lifecycle produce strictly 1 follow-up.
        const dispatched = yield* runScenario({
          threads: [botThread, workerThread],
          shells,
          events: [
            completedEvent("run-wake-1", "msg-distracted"),
            completedEvent("run-wake-2", "msg-second"),
          ],
        });
        assert.equal(dispatched.length, 1);
        const wake = dispatched[0]!;
        assert.equal(wake.type, "message.dispatch");
        if (wake.type === "message.dispatch") {
          assert.equal(wake.threadId, botId);
          assert.equal(
            wake.commandId,
            CommandId.make(`server:bot-watch:${botId}:request:${reqId}:unresolved-followup`),
          );
          assert.include(wake.text, "Follow-up");
          assert.include(wake.text, "t3_bot_ask_user");
          assert.include(wake.text, "answerItems");
        }

        // Fresh reactor instance (simulated restart) seeing the follow-up run itself complete does not loop.
        const afterRestart = yield* runScenario({
          threads: [botThread, workerThread],
          shells,
          event: completedEvent(
            "run-followup",
            `message:bot-watch:${botId}:request:${reqId}:unresolved-followup`,
          ),
        });
        assert.equal(afterRestart.length, 0);

        // No follow-up when the bot already opened t3_bot_ask_user.
        const botAlreadyAsked = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              botId,
              makeThreadShell(botThread, {
                status: "completed",
                activeRunId: null,
                pendingRuntimeRequest: {
                  id: RuntimeRequestId.make("bot-ask:1"),
                  kind: "user_input",
                  createdAt: runEnd,
                },
              }),
            ],
            [workerId, shells.get(workerId)!],
          ]),
          event: completedEvent("run-asked", "msg-asked"),
        });
        assert.equal(botAlreadyAsked.length, 0);

        // No follow-up when the watched request is already resolved.
        const alreadyResolved = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [botId, shells.get(botId)!],
            [
              workerId,
              makeThreadShell(workerThread, { status: "running", pendingRuntimeRequest: null }),
            ],
          ]),
          event: completedEvent("run-resolved", "msg-resolved"),
        });
        assert.equal(alreadyResolved.length, 0);

        // No follow-up when the pending request arrived after the bot run began.
        const newerRequest = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [botId, shells.get(botId)!],
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "waiting",
                pendingRuntimeRequest: {
                  id: RuntimeRequestId.make("req-newer"),
                  kind: "user_input",
                  createdAt: runEnd,
                },
              }),
            ],
          ]),
          event: completedEvent("run-before-req", "msg-before-req"),
        });
        assert.equal(newerRequest.length, 0);
      }),
  );

  it("formats 3-tier bot hierarchy, launch override, pin guidance, and active pin ages in bot turn context", () => {
    const now = DateTime.makeUnsafe("2026-12-14T12:00:00.000Z");
    const empty = formatBotTurnContext(
      {
        instructions: "",
        subscription: { kind: "none" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
      },
      now,
    );
    assert.include(empty, "inbox and coordinator only");
    assert.include(empty, "Bot → Top-level Task Thread → Task Subagents");
    assert.include(empty, "t3_thread_list");
    assert.include(empty, "t3_thread_send");
    assert.include(empty, "t3_thread_launch");
    assert.include(empty, "automatically added to your waiting list");
    assert.include(empty, "only when the user asks for a new thread");
    assert.include(empty, "delegate_task");
    assert.include(empty, "t3_bot_pins");
    assert.include(empty, "Pin the action, not the news.");
    assert.include(empty, "- Pins (0/12): none");

    const withPins = formatBotTurnContext(
      {
        instructions: "Track release readiness.",
        subscription: { kind: "all_projects" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
        pins: [
          {
            id: "p1",
            title: "Test uncommitted Bots WIP on main",
            runId: RunId.make("run:turn-1"),
            createdAt: DateTime.makeUnsafe("2026-12-14T10:00:00.000Z"),
          },
          {
            id: "p4",
            title: "Run vp run migrate-dev-db after merging",
            messageId: MessageId.make("msg:turn-4"),
            createdAt: DateTime.makeUnsafe("2026-12-09T12:00:00.000Z"),
          },
        ],
      },
      now,
    );
    assert.include(
      withPins,
      '- Pins (2/12): p1 "Test uncommitted Bots WIP on main" (run run:turn-1, 2h old); p4 "Run vp run migrate-dev-db after merging" (message msg:turn-4, 5d old)',
    );
  });

  it.effect(
    "skips intermediate turn-finished wakes while watched thread waits on completion-holding background work or queued turns, but still wakes on failure, pending requests, or unawaited commands",
    () =>
      Effect.gen(function* () {
        const botId = ThreadId.make("bot-bg-filter");
        const workerId = ThreadId.make("worker-bg-filter");
        const botThread = makeThread(botId, PROJECT_A, "Bonsai experiments", {
          instructions: "",
          subscription: { kind: "none" },
          watchedThreadIds: [workerId],
          ignoredThreadIds: [],
        });
        const workerThread = makeThread(workerId, PROJECT_A, "irtsc");
        const completedRunEvent = (
          runId: string,
          status: "completed" | "failed" = "completed",
        ): OrchestrationV2DomainEvent => ({
          id: EventId.make(`evt-${runId}`),
          type: "run.updated",
          threadId: workerId,
          runId: RunId.make(runId),
          occurredAt: NOW,
          payload: {
            id: RunId.make(runId),
            threadId: workerId,
            ordinal: 1,
            userMessageId: MessageId.make(`msg-${runId}`),
            rootNodeId: NodeId.make(`node-${runId}`),
            activeAttemptId: null,
            providerInstanceId: PROVIDER_INSTANCE,
            providerThreadId: null,
            modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
            status,
            checkpointId: null,
            contextHandoffId: null,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
          },
        });

        // 1. Delegated subagent holding completion -> skip turn_finished wake.
        const whileSubagentRunning = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "completed",
                pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
                runningSubagentCount: 1,
              }),
            ],
          ]),
          event: completedRunEvent("run-subagent"),
        });
        assert.equal(whileSubagentRunning.length, 0);

        // 2. Awaited command (e.g. codex review) holding completion -> skip.
        const whileAwaitedCmd = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "completed",
                pendingBackgroundTasks: [{ taskId: "cmd-1", kind: "command", awaited: true }],
              }),
            ],
          ]),
          event: completedRunEvent("run-awaited-cmd"),
        });
        assert.equal(whileAwaitedCmd.length, 0);

        // 3. Another queued turn ready on the watched thread -> skip intermediate completion.
        const whileQueuedNext = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([[workerId, makeThreadShell(workerThread, { status: "completed" })]]),
          readyQueuedThreadIds: new Set([workerId]),
          event: completedRunEvent("run-queued-next"),
        });
        assert.equal(whileQueuedNext.length, 0);

        // 4. Unawaited dev server command does NOT hold completion -> wake bot.
        const withDevServer = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "completed",
                pendingBackgroundTasks: [{ taskId: "dev-1", kind: "command" }],
              }),
            ],
          ]),
          event: completedRunEvent("run-dev-server"),
        });
        assert.equal(withDevServer.length, 1);

        // 5. Background task needing user action (e.g. sign-in link) -> ALWAYS wake.
        const withUserAction = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "completed",
                pendingBackgroundTasks: [
                  { taskId: "auth-1", kind: "background_task", needsUserAction: true },
                ],
              }),
            ],
          ]),
          event: completedRunEvent("run-user-action"),
        });
        assert.equal(withUserAction.length, 1);

        // 6. Failed run with subagent still recorded -> ALWAYS wake.
        const onFailure = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "failed",
                pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
              }),
            ],
          ]),
          event: completedRunEvent("run-failed", "failed"),
        });
        assert.equal(onFailure.length, 1);

        // 7. Pending runtime request while holding background work -> ALWAYS wake.
        const withPendingReq = yield* runScenario({
          threads: [botThread, workerThread],
          shells: new Map([
            [
              workerId,
              makeThreadShell(workerThread, {
                status: "waiting",
                pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
                pendingRuntimeRequest: {
                  id: RuntimeRequestId.make("req-hold"),
                  kind: "user_input",
                  createdAt: NOW,
                },
              }),
            ],
          ]),
          event: completedRunEvent("run-pending-req"),
        });
        assert.equal(withPendingReq.length, 1);
      }),
  );

  it("merges cross-thread bot-watch entries, preserves pending requests, formats batches, and parses legacy wakes", () => {
    const workerA = ThreadId.make("worker-a");
    const workerB = ThreadId.make("worker-b");
    const merged = mergeBotWatchEntries(
      [
        {
          sourceThreadId: workerA,
          sourceProjectId: PROJECT_A,
          sourceThreadTitle: "irtsc",
          kind: "turn_finished",
          relationship: "watched",
          runId: RunId.make("run:a:1"),
        },
        {
          sourceThreadId: workerA,
          sourceProjectId: PROJECT_A,
          sourceThreadTitle: "irtsc",
          kind: "pending_user_input",
          relationship: "watched",
          requestId: RuntimeRequestId.make("req:a:1"),
        },
      ],
      [
        {
          sourceThreadId: workerA,
          sourceProjectId: PROJECT_A,
          sourceThreadTitle: "irtsc",
          kind: "turn_finished",
          relationship: "watched",
          runId: RunId.make("run:a:2"),
        },
        {
          sourceThreadId: workerA,
          sourceProjectId: PROJECT_A,
          sourceThreadTitle: "irtsc",
          kind: "pending_approval",
          relationship: "watched",
          requestId: RuntimeRequestId.make("req:a:2"),
        },
        {
          sourceThreadId: workerB,
          sourceProjectId: PROJECT_B,
          sourceThreadTitle: "irui",
          kind: "turn_finished",
          relationship: "subscribed",
          runId: RunId.make("run:b:1"),
        },
      ],
    );
    assert.equal(merged.length, 4);
    assert.equal(
      merged.find((e) => e.sourceThreadId === workerA && e.kind === "turn_finished")?.runId,
      "run:a:2",
    );
    assert.equal(
      merged.find((e) => e.sourceThreadId === workerA && e.requestId === "req:a:1")?.kind,
      "pending_user_input",
    );
    assert.equal(
      merged.find((e) => e.sourceThreadId === workerA && e.requestId === "req:a:2")?.kind,
      "pending_approval",
    );

    const collapsed = collapseTurnFinishedUnderPendingRequest(merged);
    assert.equal(collapsed.length, 3);
    const wake = formatBotWatchWake([collapsed[0]!, ...collapsed.slice(1)]);
    assert.include(wake.text, "[Bot watch] 2 watched threads have updates:");
    assert.include(wake.text, "irtsc");
    assert.include(wake.text, "req:a:1");
    assert.include(wake.text, "req:a:2");
    assert.include(wake.text, "irui");
    assert.include(wake.text, "t3_bot_watchlist");

    const legacyParsed = extractBotWatchEntries({
      id: MessageId.make("message:bot-watch:bot-1:run:run-legacy:completed"),
      text: '[Bot watch] Thread "worker-a" finished a turn (run run:legacy:7). Title: "irtsc" (threadId: worker-a, projectId: project-a). This thread is on your waiting list. Read it with t3_thread_read if needed.',
      notification: {
        source: { kind: "monitor" },
        outcome: "updated",
        summary: "irtsc: Thread finished a turn",
      },
    });
    assert.deepEqual(legacyParsed, [
      {
        sourceThreadId: workerA,
        sourceProjectId: PROJECT_A,
        sourceThreadTitle: "irtsc",
        kind: "turn_finished",
        relationship: "watched",
        runId: RunId.make("run:legacy:7"),
      },
    ]);
  });

  it.effect(
    "delivers a deferred completion wake once completion-holding background work settles without a new run",
    () =>
      Effect.gen(function* () {
        const botId = ThreadId.make("bot-deferred");
        const workerId = ThreadId.make("worker-deferred");
        const runId = RunId.make("run-deferred-1");
        const botThread = makeThread(botId, PROJECT_A, "Bonsai experiments", {
          instructions: "",
          subscription: { kind: "none" },
          watchedThreadIds: [workerId],
          ignoredThreadIds: [],
        });
        const workerThread = makeThread(workerId, PROJECT_A, "irtsc");

        const dispatched = yield* Ref.make<Array<OrchestrationV2Command>>([]);
        let workerShell = makeThreadShell(workerThread, {
          latestRunId: runId,
          status: "completed",
          pendingBackgroundTasks: [{ taskId: "cmd-review", kind: "command", awaited: true }],
        });

        const layer = BotWatchReactor.layer.pipe(
          Layer.provide(
            Layer.succeed(Orchestrator.OrchestratorV2, {
              dispatch: (command: OrchestrationV2Command) =>
                Ref.update(dispatched, (list) => [...list, command]).pipe(
                  Effect.as({ sequence: 1 } as never),
                ),
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
          ),
          Layer.provide(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThread: (threadId: ThreadId) =>
                Effect.succeed(
                  threadId === botId ? botThread : threadId === workerId ? workerThread : null,
                ),
              getThreadShell: (threadId: ThreadId) =>
                Effect.succeed(threadId === workerId ? workerShell : null),
              canStartQueuedRun: () => Effect.succeed(false),
              listBotThreads: () => Effect.succeed([botThread]),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          ),
        );

        yield* BotWatchReactor.BotWatchReactor.pipe(
          Effect.flatMap((reactor) =>
            Effect.gen(function* () {
              // Run completes while awaited command is still running -> deferred (0 wakes yet).
              yield* reactor.handle({
                id: EventId.make("evt-deferred-complete"),
                type: "run.updated",
                threadId: workerId,
                runId,
                occurredAt: NOW,
                payload: {
                  id: runId,
                  threadId: workerId,
                  ordinal: 1,
                  userMessageId: MessageId.make("msg-deferred-1"),
                  rootNodeId: NodeId.make("node-deferred-1"),
                  activeAttemptId: null,
                  providerInstanceId: PROVIDER_INSTANCE,
                  providerThreadId: null,
                  modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
                  status: "completed",
                  checkpointId: null,
                  contextHandoffId: null,
                  requestedAt: NOW,
                  startedAt: NOW,
                  completedAt: NOW,
                },
              });
              assert.equal((yield* Ref.get(dispatched)).length, 0);

              // Background command settles silently via provider-thread.updated -> deferred wake delivers.
              workerShell = makeThreadShell(workerThread, {
                latestRunId: runId,
                status: "completed",
                pendingBackgroundTasks: [],
              });
              yield* reactor.handle({
                id: EventId.make("evt-deferred-settled"),
                type: "provider-thread.updated",
                threadId: workerId,
                providerInstanceId: PROVIDER_INSTANCE,
                occurredAt: NOW,
                payload: {
                  id: ProviderThreadId.make("pt-deferred"),
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: PROVIDER_INSTANCE,
                  providerSessionId: null,
                  appThreadId: workerId,
                  ownerNodeId: null,
                  nativeThreadRef: null,
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: 1,
                  lastRunOrdinal: 1,
                  handoffIds: [],
                  forkedFrom: null,
                  pendingBackgroundTasks: [],
                  createdAt: NOW,
                  updatedAt: NOW,
                },
              });
            }),
          ),
          Effect.provide(layer),
        );

        const commands = yield* Ref.get(dispatched);
        assert.equal(commands.length, 1);
        const wake = commands[0]!;
        assert.equal(wake.type, "message.dispatch");
        if (wake.type === "message.dispatch") {
          assert.equal(wake.threadId, botId);
          assert.include(wake.text, runId);
        }
      }),
  );
});
