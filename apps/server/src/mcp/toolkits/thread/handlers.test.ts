import { expect, it } from "@effect/vitest";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import { normalizeAnswerKeys, queueEntry, resolvePendingRequestAnswers } from "./handlers.ts";
import * as Effect from "effect/Effect";

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});

it.effect(
  "resolvePendingRequestAnswers supports normalized ids, legacy raw question keys, and answerItems",
  () =>
    Effect.gen(function* () {
      const longQuestion = 'After running `vp check`, should we ship "staging" first?';
      const questions = [
        { id: "q0", question: longQuestion },
        { id: "q1", question: "Pick target regions" },
      ];

      expect(
        yield* resolvePendingRequestAnswers(
          { answers: { q0: "Yes", q1: ["us", "eu"] } },
          questions,
        ),
      ).toEqual({ q0: "Yes", q1: ["us", "eu"] });

      expect(
        yield* resolvePendingRequestAnswers({ answers: { [longQuestion]: "Yes" } }, questions),
      ).toEqual({ q0: "Yes" });

      expect(
        yield* resolvePendingRequestAnswers(
          {
            answerItems: [
              { questionIndex: 0, answer: "Yes" },
              { questionId: "q1", answers: ["us", "eu"] },
            ],
          },
          questions,
        ),
      ).toEqual({ q0: "Yes", q1: ["us", "eu"] });

      // Legacy in-flight request whose question.id is still the long raw question text.
      expect(
        yield* resolvePendingRequestAnswers(
          { answerItems: [{ questionIndex: 0, answer: "Ship it" }] },
          [{ id: longQuestion, question: longQuestion }],
        ),
      ).toEqual({ [longQuestion]: "Ship it" });

      for (const invalid of [
        {},
        { answerItems: [] },
        { answerItems: [{ answer: "No target" }] },
        { answerItems: [{ questionIndex: 0 }] },
        { answerItems: [{ questionIndex: 0, answer: "A", answers: ["A"] }] },
        { answerItems: [{ questionIndex: 5, answer: "Out of range" }] },
        { answerItems: [{ questionId: "unknown", answer: "Nope" }] },
        { answerItems: [{ questionId: "q0", questionIndex: 1, answer: "Mismatch" }] },
        {
          answers: { q0: "Direct" },
          answerItems: [{ questionIndex: 0, answer: "Duplicate" }],
        },
      ]) {
        const error = yield* Effect.flip(resolvePendingRequestAnswers(invalid, questions));
        expect(error.code).toBe("invalid_request");
      }
    }),
);
