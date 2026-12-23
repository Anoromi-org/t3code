import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  effectiveThreadBot,
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { forkParked } from "../serverActivation.ts";
import {
  BOT_WATCH_MESSAGE_ID_PREFIX,
  botMatchesThread,
  formatBotWatchWake,
  hasActionablePendingRequest,
  isBotShellBusy,
  shouldSkipCompletedTurnWake,
} from "./botWatchWake.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  isOrchestrationV2WorkActive,
  type MonitorBotWatchEntry,
  type MonitorBotWatchKind,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { turnItemUpdateCanEndBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export class BotWatchReactor extends Context.Service<
  BotWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/BotWatchReactor") {}

const MAX_TRACKED_FOLLOWUP_KEYS = 1_000;

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const reactions = yield* KeyedLock.makeRunner<string>();
  const followupDispatched = new Set<string>();
  const deferredCompletionByThread = new Map<ThreadId, RunId>();

  const recordFollowupDispatched = (key: string): void => {
    followupDispatched.add(key);
    if (followupDispatched.size > MAX_TRACKED_FOLLOWUP_KEYS) {
      const oldest = followupDispatched.values().next().value;
      if (oldest !== undefined) followupDispatched.delete(oldest);
    }
  };

  const recordDeferredCompletion = (threadId: ThreadId, runId: RunId): void => {
    deferredCompletionByThread.delete(threadId);
    deferredCompletionByThread.set(threadId, runId);
    if (deferredCompletionByThread.size > MAX_TRACKED_FOLLOWUP_KEYS) {
      const oldest = deferredCompletionByThread.keys().next().value;
      if (oldest !== undefined) deferredCompletionByThread.delete(oldest);
    }
  };

  const wakeBot = Effect.fnUntraced(function* (input: {
    readonly botThreadId: ThreadId;
    readonly sourceThread: Pick<OrchestrationV2AppThread, "id">;
    readonly eventKey: string;
    readonly entry: MonitorBotWatchEntry;
  }) {
    const key = `${input.botThreadId}:${input.eventKey}`;
    const wake = formatBotWatchWake([input.entry]);
    yield* reactions.run(
      key,
      engine
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:bot-watch:${key}`),
          threadId: input.botThreadId,
          messageId: MessageId.make(`${BOT_WATCH_MESSAGE_ID_PREFIX}${key}`),
          text: wake.text,
          notification: wake.notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotWatchReactor wake dispatch failed", {
              botThreadId: input.botThreadId,
              sourceThreadId: input.sourceThread.id,
              eventKey: input.eventKey,
              cause,
            }),
          ),
        ),
    );
  });

  const handleCompletedBotRun = Effect.fnUntraced(function* (
    botThread: OrchestrationV2AppThread,
    botConfig: OrchestrationV2ThreadBotConfig,
    run: OrchestrationV2Run,
  ) {
    if (botConfig.watchedThreadIds.length === 0) return;

    const botShell = yield* projections
      .getThreadShell(botThread.id)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (botShell === null || isBotShellBusy(botShell) || hasActionablePendingRequest(botShell)) {
      return;
    }

    const runBoundaryMs = DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
    for (const watchedThreadId of botConfig.watchedThreadIds) {
      const watchedShell = yield* projections
        .getThreadShell(watchedThreadId)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (
        watchedShell === null ||
        watchedShell.archivedAt !== null ||
        watchedShell.deletedAt != null ||
        !isListedThreadLineage(watchedShell.lineage)
      ) {
        continue;
      }
      const pending = watchedShell.pendingRuntimeRequest;
      if (pending === null || pending.kind === "auth_refresh") continue;
      // Requests created after this bot run began have their own initial wake; do not race it.
      if (DateTime.toEpochMillis(pending.createdAt) > runBoundaryMs) continue;

      const eventKey = `request:${pending.id}:unresolved-followup`;
      const dedupeKey = `${botThread.id}:${eventKey}`;
      if (
        followupDispatched.has(dedupeKey) ||
        run.userMessageId === MessageId.make(`${BOT_WATCH_MESSAGE_ID_PREFIX}${dedupeKey}`)
      ) {
        continue;
      }

      recordFollowupDispatched(dedupeKey);
      const kind: MonitorBotWatchKind =
        pending.kind === "user_input"
          ? "unresolved_user_input_followup"
          : "unresolved_approval_followup";

      yield* wakeBot({
        botThreadId: botThread.id,
        sourceThread: { id: watchedShell.id },
        eventKey,
        entry: {
          sourceThreadId: watchedShell.id,
          sourceProjectId: watchedShell.projectId,
          sourceThreadTitle: watchedShell.title,
          kind,
          relationship: "watched",
          requestId: pending.id,
        },
      });
      return;
    }
  });

  const handle: BotWatchReactor["Service"]["handle"] = Effect.fnUntraced(function* (event) {
    let eventKey: string | null = null;
    let kind: MonitorBotWatchKind | null = null;
    let runId: MonitorBotWatchEntry["runId"];
    let requestId: MonitorBotWatchEntry["requestId"];
    let fromDeferredSettlement = false;

    if (
      event.type === "run.updated" &&
      (event.payload.status === "completed" || event.payload.status === "failed")
    ) {
      deferredCompletionByThread.delete(event.threadId);
      eventKey = `run:${event.payload.id}:${event.payload.status}`;
      kind = event.payload.status === "failed" ? "turn_failed" : "turn_finished";
      runId = event.payload.id;
    } else if (
      event.type === "runtime-request.updated" &&
      event.payload.status === "pending" &&
      event.payload.kind !== "auth_refresh"
    ) {
      eventKey = `request:${event.payload.id}`;
      kind = event.payload.kind === "user_input" ? "pending_user_input" : "pending_approval";
      requestId = event.payload.id;
    } else if (
      (event.type === "provider-thread.updated" ||
        event.type === "thread.pull-request-synced" ||
        event.type === "thread.pull-request-link-updated" ||
        (event.type === "turn-item.updated" && turnItemUpdateCanEndBackgroundWork(event.payload)) ||
        (event.type === "subagent.updated" &&
          !isOrchestrationV2WorkActive(event.payload.status))) &&
      deferredCompletionByThread.has(event.threadId)
    ) {
      const deferredRunId = deferredCompletionByThread.get(event.threadId)!;
      eventKey = `run:${deferredRunId}:completed`;
      kind = "turn_finished";
      runId = deferredRunId;
      fromDeferredSettlement = true;
    } else {
      return;
    }

    const sourceThread = yield* projections
      .getThread(event.threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (
      sourceThread === null ||
      sourceThread.archivedAt !== null ||
      sourceThread.deletedAt !== null ||
      !isListedThreadLineage(sourceThread.lineage)
    ) {
      deferredCompletionByThread.delete(event.threadId);
      return;
    }

    const completedBotConfig = effectiveThreadBot(sourceThread);
    if (completedBotConfig !== undefined) {
      deferredCompletionByThread.delete(event.threadId);
      if (event.type === "run.updated" && event.payload.status === "completed") {
        yield* handleCompletedBotRun(sourceThread, completedBotConfig, event.payload);
      }
      return;
    }

    if (sourceThread.bot !== undefined) {
      deferredCompletionByThread.delete(event.threadId);
      return;
    }

    // Do not spam bots on intermediate turn completions while the watched thread is still waiting
    // on its own completion-holding background work (subagents, awaited commands, queued runs).
    // Defer the completion wake so if background work settles without a new run, the bot still wakes.
    if (kind === "turn_finished" && runId !== undefined) {
      const sourceShell = yield* projections
        .getThreadShell(sourceThread.id)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (sourceShell !== null) {
        if (
          fromDeferredSettlement &&
          (sourceShell.latestRunId !== runId || sourceShell.status !== "completed")
        ) {
          deferredCompletionByThread.delete(sourceThread.id);
          return;
        }
        const hasReadyQueuedRun =
          typeof projections.canStartQueuedRun === "function"
            ? yield* projections
                .canStartQueuedRun(sourceThread.id)
                .pipe(Effect.catchCause(() => Effect.succeed(false)))
            : false;
        if (shouldSkipCompletedTurnWake(sourceShell, hasReadyQueuedRun)) {
          recordDeferredCompletion(sourceThread.id, runId);
          return;
        }
        deferredCompletionByThread.delete(sourceThread.id);
      } else if (fromDeferredSettlement) {
        return;
      }
    }

    const bots = yield* projections
      .listBotThreads()
      .pipe(Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<OrchestrationV2AppThread>)));
    if (bots.length === 0) return;

    const activeBots = bots.flatMap((botThread) => {
      if (
        botThread.id === sourceThread.id ||
        botThread.archivedAt !== null ||
        botThread.deletedAt !== null
      ) {
        return [];
      }
      const botConfig = effectiveThreadBot(botThread);
      return botConfig === undefined ? [] : [{ thread: botThread, config: botConfig }];
    });
    if (activeBots.length === 0) return;

    const isWatchedByActiveBot = activeBots.some(({ config }) =>
      config.watchedThreadIds.includes(sourceThread.id),
    );

    for (const { thread: botThread, config: botConfig } of activeBots) {
      const match = botMatchesThread(botConfig, sourceThread);
      if (match === null) continue;
      if (match === "subscribed" && isWatchedByActiveBot) continue;

      yield* wakeBot({
        botThreadId: botThread.id,
        sourceThread,
        eventKey,
        entry: {
          sourceThreadId: sourceThread.id,
          sourceProjectId: sourceThread.projectId,
          sourceThreadTitle: sourceThread.title,
          kind,
          relationship: match,
          ...(runId === undefined ? {} : { runId }),
          ...(requestId === undefined ? {} : { requestId }),
        },
      });
    }
  });

  const seedDeferredCompletions = Effect.fn("BotWatchReactor.seedDeferredCompletions")(
    function* () {
      const bots = yield* projections
        .listBotThreads()
        .pipe(
          Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<OrchestrationV2AppThread>)),
        );
      const activeBots = bots.flatMap((botThread) => {
        if (botThread.archivedAt !== null || botThread.deletedAt !== null) return [];
        const config = effectiveThreadBot(botThread);
        return config === undefined ? [] : [{ thread: botThread, config }];
      });
      if (activeBots.length === 0) return;

      const watchedIds = new Set<ThreadId>();
      let hasSubscribedBot = false;
      for (const { config } of activeBots) {
        for (const id of config.watchedThreadIds) watchedIds.add(id);
        if (config.subscription.kind !== "none") hasSubscribedBot = true;
      }

      const considerShell = Effect.fnUntraced(function* (
        shell: NonNullable<Effect.Success<ReturnType<typeof projections.getThreadShell>>>,
      ) {
        if (
          shell.archivedAt !== null ||
          shell.deletedAt != null ||
          shell.bot !== undefined ||
          !isListedThreadLineage(shell.lineage) ||
          shell.status !== "completed" ||
          shell.latestRunId === null
        ) {
          return;
        }
        const hasReadyQueuedRun =
          typeof projections.canStartQueuedRun === "function"
            ? yield* projections
                .canStartQueuedRun(shell.id)
                .pipe(Effect.catchCause(() => Effect.succeed(false)))
            : false;
        if (shouldSkipCompletedTurnWake(shell, hasReadyQueuedRun)) {
          recordDeferredCompletion(shell.id, shell.latestRunId);
        }
      });

      if (hasSubscribedBot && typeof projections.getShellSnapshot === "function") {
        const snapshot = yield* projections
          .getShellSnapshot({ location: "active" })
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (snapshot !== null) {
          for (const shell of snapshot.threads) {
            if (activeBots.some(({ config }) => botMatchesThread(config, shell) !== null)) {
              yield* considerShell(shell);
            }
          }
          return;
        }
      }

      for (const threadId of watchedIds) {
        const shell = yield* projections
          .getThreadShell(threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (shell !== null) yield* considerShell(shell);
      }
    },
  );

  const start: BotWatchReactor["Service"]["start"] = Effect.fn("BotWatchReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          handle(event).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("BotWatchReactor event handler failed", {
                eventType: event.type,
                cause,
              }),
            ),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotWatchReactor event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        seedDeferredCompletions().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotWatchReactor startup deferred-completion seed failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, handle } satisfies BotWatchReactor["Service"];
});

export const layer = Layer.effect(BotWatchReactor, make);
