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
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { formatBotTriagePreview, splitBotTriageMessage } from "@t3tools/shared/botTriage";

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
  const marked = replies.filter((message) => message.text.includes("<!-- t3:item"));
  if (marked.length > 0) return marked.flatMap(toDrafts);
  const last = replies.at(-1);
  return last === undefined ? [] : toDrafts(last);
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  /** Queues a finished wake's reply. A run the user started answers them, so it stays in the feed. */
  const handleEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type !== "run.updated" || event.payload.status !== "completed") return;
    const bot = effectiveThreadBot(yield* projections.getThread(event.threadId));
    if (bot?.triageQueueEnabled !== true) return;
    const { messages } = yield* projections.getThreadRecords(event.threadId, ["messages"], {
      messageRunIds: [event.payload.id],
    });
    const prompt = messages.find((message) => message.id === event.payload.userMessageId);
    if (prompt === undefined || prompt.createdBy === "user") return;
    // Ingested even without items, so clients stop holding the wake back.
    yield* engine.dispatch({
      type: "thread.bot.triage.ingest",
      commandId: CommandId.make(`server:bot-triage:${event.threadId}:run:${event.payload.id}`),
      threadId: event.threadId,
      runId: event.payload.id,
      items: botTriageDrafts(messages),
    });
  });

  const handle: BotTriageReactor["Service"]["handle"] = (event) =>
    handleEvent(event).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("BotTriageReactor event handler failed", {
          eventType: event.type,
          cause,
        }),
      ),
    );

  const start: BotTriageReactor["Service"]["start"] = Effect.fn("BotTriageReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("BotTriageReactor event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, handle } satisfies BotTriageReactor["Service"];
});

export const layer = Layer.effect(BotTriageReactor, make);
