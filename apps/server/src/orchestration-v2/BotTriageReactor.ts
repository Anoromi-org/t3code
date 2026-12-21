import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  effectiveThreadBot,
  type OrchestrationV2BotTriageItemDraft,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { parseBotTriageSections } from "@t3tools/shared/botTriage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { formatBotTriagePreview, splitBotTriageMessage } from "@t3tools/shared/botTriage";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { hasBotTriageMarkers } from "@t3tools/shared/botTriage";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

export class BotTriageReactor extends Context.Service<
  BotTriageReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/BotTriageReactor") {}

/**
 * One run's assistant messages as queue items. Marked sections become items; without markers the
 * run's last message is one item, so commentary on the way to a reply does not crowd the queue.
 */
function botTriageDrafts(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): ReadonlyArray<OrchestrationV2BotTriageItemDraft> {
  const replies = messages.filter(
    (message) => message.role === "assistant" && !message.streaming && message.text.trim() !== "",
  );
  const toDrafts = (message: OrchestrationV2ConversationMessage) => {
    const split = splitBotTriageMessage(message.text);
    const hasLead = split.sections.length > 0 && split.lead.length > 0;
    return parseBotTriageSections(message.text).map(
      (section): OrchestrationV2BotTriageItemDraft => {
        const preview = formatBotTriagePreview(section.text);
        return {
          messageId: message.id,
          ...(message.runId === null ? {} : { runId: message.runId }),
          sectionIndex: section.sectionIndex,
          priority: section.priority,
          title: section.title,
          excerpt: section.excerpt,
          ...(preview.length > 0 ? { preview } : {}),
          ...(hasLead ? { leadPending: true as const } : {}),
        };
      },
    );
  };
  const marked = replies.filter((message) => hasBotTriageMarkers(message.text));
  if (marked.length > 0) return marked.flatMap(toDrafts);
  const last = replies.at(-1);
  return last === undefined ? [] : toDrafts(last);
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const botLocks = yield* KeyedLock.make<ThreadId>();
  const reconciledBots = new Set<ThreadId>();

  const ingestCompletedRun = Effect.fnUntraced(function* (
    threadId: ThreadId,
    run: Pick<OrchestrationV2Run, "id" | "userMessageId" | "triageSuppressed">,
  ) {
    if (run.triageSuppressed === true) return;
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [run.id],
    });
    const prompt = messages.find((message) => message.id === run.userMessageId);
    // Exempt runs started or steered by a human so user replies never disappear into a suppressed wake.
    if (
      prompt === undefined ||
      prompt.createdBy === "user" ||
      messages.some((message) => message.role === "user" && message.createdBy === "user")
    ) {
      return;
    }
    // Ingested even without items, so clients stop holding the wake back.
    yield* engine.dispatch({
      type: "thread.bot.triage.ingest",
      commandId: CommandId.make(`server:bot-triage:${threadId}:run:${run.id}`),
      threadId,
      runId: run.id,
      items: botTriageDrafts(messages),
    });
  });

  const catchUpBotLocked = Effect.fnUntraced(function* (threadId: ThreadId) {
    const botThread = yield* projections.getThread(threadId);
    if (botThread.archivedAt !== null || botThread.deletedAt !== null) {
      reconciledBots.add(threadId);
      return true;
    }
    const bot = effectiveThreadBot(botThread);
    if (bot?.triageQueueEnabled !== true) {
      reconciledBots.add(threadId);
      return true;
    }
    const completedAtOrAfter =
      bot.triageEnabledAt ?? (bot.triageLastRunId === undefined ? botThread.updatedAt : undefined);
    const missed = yield* projections.listUnprocessedBotTriageRuns({
      threadId: botThread.id,
      ...(bot.triageLastRunId === undefined ? {} : { afterRunId: bot.triageLastRunId }),
      ...(completedAtOrAfter === undefined ? {} : { completedAtOrAfter }),
    });
    for (const run of missed) {
      const result = yield* Effect.exit(ingestCompletedRun(botThread.id, run));
      if (Exit.isFailure(result)) {
        reconciledBots.delete(threadId);
        yield* Effect.logWarning("BotTriageReactor catch-up failed", {
          threadId: botThread.id,
          runId: run.id,
          cause: result.cause,
        });
        // Stop advancing past a failed run so triageLastRunId never skips it on later restarts.
        return false;
      }
    }
    reconciledBots.add(threadId);
    return true;
  });

  /** Queues a finished wake's reply. A run the user started or steered stays in the feed. */
  const handleEventLocked = Effect.fnUntraced(function* (
    event: Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>,
  ) {
    if (!reconciledBots.has(event.threadId)) {
      const recovered = yield* catchUpBotLocked(event.threadId);
      if (!recovered) return;
    }
    const bot = effectiveThreadBot(yield* projections.getThread(event.threadId));
    if (bot?.triageQueueEnabled !== true) return;
    yield* ingestCompletedRun(event.threadId, event.payload);
  });

  const handle: BotTriageReactor["Service"]["handle"] = (event) => {
    if (
      event.type !== "run.updated" ||
      event.payload.status !== "completed" ||
      event.payload.triageSuppressed === true
    ) {
      return Effect.void;
    }
    return botLocks.withLock(
      event.threadId,
      handleEventLocked(event).pipe(
        Effect.retry({ times: 2, schedule: Schedule.spaced("250 millis") }),
        Effect.catchCause((cause) => {
          reconciledBots.delete(event.threadId);
          return Effect.logWarning("BotTriageReactor event handler failed", {
            eventType: event.type,
            cause,
          });
        }),
      ),
    );
  };

  /** Reconciles completed wakes that missed live ingestion across a restart or transient error. */
  const catchUp = Effect.fn("BotTriageReactor.catchUp")(function* () {
    const bots = yield* projections
      .listBotThreads()
      .pipe(Effect.catchCause(() => Effect.succeed([])));
    for (const botThread of bots) {
      if (botThread.archivedAt !== null || botThread.deletedAt !== null) continue;
      if (effectiveThreadBot(botThread)?.triageQueueEnabled !== true) continue;
      yield* botLocks.withLock(
        botThread.id,
        catchUpBotLocked(botThread.id).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => {
            reconciledBots.delete(botThread.id);
            return Effect.logWarning("BotTriageReactor startup catch-up failed", {
              threadId: botThread.id,
              cause,
            });
          }),
        ),
      );
    }
  });

  const start: BotTriageReactor["Service"]["start"] = Effect.fn("BotTriageReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotTriageReactor event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        catchUp().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotTriageReactor startup catch-up failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, handle } satisfies BotTriageReactor["Service"];
});

export const layer = Layer.effect(BotTriageReactor, make);
