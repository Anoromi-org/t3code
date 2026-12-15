import {
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
  type RuntimeRequestId,
  type UserInputAttachmentAnswerPayload,
} from "@t3tools/contracts";
import { composerContextProviderTextForDisplay } from "@t3tools/shared/composerContextReferences";
import { mSource, msg, type M } from "gt-i18n";

export const ASYNC_ANSWER_MESSAGE_ID_PREFIX = "async-answer:";

export function asyncAnswerMessageId(requestId: string): string {
  return `${ASYNC_ANSWER_MESSAGE_ID_PREFIX}${requestId}`;
}

export type ProjectedUserInputRequestRow = OrchestrationV2ProjectedTurnItem & {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;
};

export type ProjectedUserMessageRow = OrchestrationV2ProjectedTurnItem & {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;
};

export interface AsyncQuestionAnswerResolution {
  /** Answered `user_input_request` rows keyed by their `async-answer:<requestId>` messageId. */
  readonly answeredQuestionByMessageId: ReadonlyMap<string, ProjectedUserInputRequestRow>;
  /**
   * Requests whose visible `async-answer:<requestId>` message lives in another run, so the
   * answered-question card moves to that reply's position instead of duplicating across runs.
   */
  readonly relocatedQuestionRequestIds: ReadonlySet<RuntimeRequestId>;
}

export function resolveAsyncQuestionAnswers(
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): AsyncQuestionAnswerResolution {
  const answeredQuestionByMessageId = new Map<string, ProjectedUserInputRequestRow>();
  for (const row of visibleTurnItems) {
    if (row.item.type === "user_input_request" && row.item.questionAnswer !== undefined) {
      answeredQuestionByMessageId.set(
        asyncAnswerMessageId(row.item.questionAnswer.requestId),
        row as ProjectedUserInputRequestRow,
      );
    }
  }
  const relocatedQuestionRequestIds = new Set<RuntimeRequestId>();
  if (answeredQuestionByMessageId.size > 0) {
    for (const { item } of visibleTurnItems) {
      if (
        item.type !== "user_message" ||
        (item.inputIntent === "queued_turn" && item.status === "pending")
      ) {
        continue;
      }
      const questionRow = answeredQuestionByMessageId.get(item.messageId);
      if (questionRow !== undefined && questionRow.item.runId !== item.runId) {
        relocatedQuestionRequestIds.add(questionRow.item.requestId);
      }
    }
  }
  return { answeredQuestionByMessageId, relocatedQuestionRequestIds };
}

export function withoutQuestionAnswer(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
): Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }> {
  if (item.questionAnswer === undefined) return item;
  const { questionAnswer: _questionAnswer, ...rest } = item;
  return rest;
}

export function projectRelocatedAsyncAnswerRow(
  answerRow: ProjectedUserMessageRow,
  questionRow: ProjectedUserInputRequestRow,
): ProjectedUserInputRequestRow {
  return {
    ...answerRow,
    item: {
      ...questionRow.item,
      id: answerRow.item.id,
      runId: answerRow.item.runId,
      nodeId: answerRow.item.nodeId,
      ordinal: answerRow.item.ordinal,
      startedAt: answerRow.item.startedAt,
      completedAt: answerRow.item.completedAt,
      updatedAt: answerRow.item.updatedAt,
    },
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

type AnsweredQuestion = Pick<OrchestrationV2UserInputQuestion, "id" | "options">;

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

export function getQuestionAnswerText(
  value: unknown,
  question?: Pick<AnsweredQuestion, "options">,
): string {
  if (typeof value === "string") {
    // Options with an explicit value were submitted as that value, not their label.
    const option = question?.options.find((candidate) => candidate.value === value);
    // Answers holding context chips are stored in provider form.
    return option ? option.label : composerContextProviderTextForDisplay(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => getQuestionAnswerText(entry, question))
      .filter(Boolean)
      .join(", ");
  }
  const nested = record(value);
  return nested ? getQuestionAnswerText(nested.answers, question) : "";
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  const ids = new Set([
    ...Object.keys(answer.questionTextById ?? {}),
    ...Object.keys(answer.answers),
    ...Object.keys(answer.attachmentsByQuestionId),
  ]);
  const entries = Array.from(ids, (id) => {
    const question = questions?.find((candidate) => candidate.id === id);
    const value = answer.answers[id];
    return {
      id,
      question: answer.questionTextById?.[id] || question?.question,
      text:
        question?.multiSelect && !question.required && Array.isArray(value) && value.length === 0
          ? resolve(msg("None selected"))
          : getQuestionAnswerText(value, question),
      attachments: answer.attachmentsByQuestionId[id] ?? [],
    };
  });
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}
