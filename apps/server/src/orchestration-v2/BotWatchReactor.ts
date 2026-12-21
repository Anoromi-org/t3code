import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  effectiveThreadBot,
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class BotWatchReactor extends Context.Service<
  BotWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/BotWatchReactor") {}

function botMatchesThread(
  bot: OrchestrationV2ThreadBotConfig,
  thread: Pick<OrchestrationV2AppThread, "id" | "projectId">,
): "watched" | "subscribed" | null {
  if (bot.watchedThreadIds.includes(thread.id)) return "watched";
  if (bot.ignoredThreadIds.includes(thread.id)) return null;
  if (bot.subscription.kind === "all_projects") return "subscribed";
  if (
    bot.subscription.kind === "projects" &&
    bot.subscription.projectIds.includes(thread.projectId)
  ) {
    return "subscribed";
  }
  return null;
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const reactions = yield* KeyedLock.makeRunner<string>();

  const wakeBot = Effect.fnUntraced(function* (input: {
    readonly botThreadId: ThreadId;
    readonly sourceThread: OrchestrationV2AppThread;
    readonly eventKey: string;
    readonly summary: string;
    readonly text: string;
  }) {
    const key = `${input.botThreadId}:${input.eventKey}`;
    yield* reactions.run(
      key,
      engine
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:bot-watch:${key}`),
          threadId: input.botThreadId,
          messageId: MessageId.make(`message:bot-watch:${key}`),
          text: input.text,
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: input.summary,
          },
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

  const handle: BotWatchReactor["Service"]["handle"] = Effect.fnUntraced(function* (event) {
    let eventKey: string | null = null;
    let summary = "";
    let detailPrompt = "";

    if (
      event.type === "run.updated" &&
      (event.payload.status === "completed" || event.payload.status === "failed")
    ) {
      eventKey = `run:${event.payload.id}:${event.payload.status}`;
      const outcome = event.payload.status === "failed" ? "failed" : "finished a turn";
      summary = `Thread ${outcome}`;
      detailPrompt = `Thread "${event.threadId}" ${outcome} (run ${event.payload.id}).`;
    } else if (
      event.type === "runtime-request.updated" &&
      event.payload.status === "pending" &&
      event.payload.kind !== "auth_refresh"
    ) {
      eventKey = `request:${event.payload.id}`;
      const kindLabel =
        event.payload.kind === "user_input" ? "is awaiting user input" : "needs approval";
      summary = `Thread ${kindLabel}`;
      detailPrompt = `Thread "${event.threadId}" ${kindLabel} (requestId ${event.payload.id}). Read it with t3_pending_request action read, threadId ${event.threadId}, and requestId ${event.payload.id}.`;
    } else {
      return;
    }

    const sourceThread = yield* projections
      .getThread(event.threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (
      sourceThread === null ||
      sourceThread.bot !== undefined ||
      sourceThread.archivedAt !== null ||
      sourceThread.deletedAt !== null ||
      !isListedThreadLineage(sourceThread.lineage)
    ) {
      return;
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

      const relationshipNote =
        match === "watched"
          ? "This thread is on your waiting list."
          : "This thread is in your subscribed scope and not yet triaged; call t3_bot_watchlist with action watch to track it or ignore to stop waking on it.";
      const text = [
        `[Bot watch] ${detailPrompt}`,
        `Title: "${sourceThread.title}" (threadId: ${sourceThread.id}, projectId: ${sourceThread.projectId}).`,
        relationshipNote,
        "Read it with t3_thread_read if needed. Handle or steer it quietly when your instructions cover it; otherwise call t3_bot_ask_user with a concise question and options for the user.",
      ].join(" ");

      yield* wakeBot({
        botThreadId: botThread.id,
        sourceThread,
        eventKey,
        summary: `${sourceThread.title}: ${summary}`,
        text,
      });
    }
  });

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
    },
  );

  return { start, handle } satisfies BotWatchReactor["Service"];
});

export const layer = Layer.effect(BotWatchReactor, make);
