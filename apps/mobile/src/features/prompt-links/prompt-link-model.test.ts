import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { parseThreadLinkPrompt } from "@t3tools/shared/promptLinks";
import { describe, expect, it } from "vite-plus/test";

import {
  linkedPromptDraft,
  linkedThreadDraftAction,
  promptLinkSearchFromParams,
  stepPendingPromptLink,
} from "./prompt-link-model";

describe("promptLinkSearchFromParams", () => {
  it("round-trips decoded route params into the shared parser", () => {
    const search = promptLinkSearchFromParams({
      prompt: "Fix the bug & add tests = done?",
      repo: ["pingdotgg/t3code", "ignored/second"],
      provider: "codex",
      screen: "NewTask",
    });

    expect(parseNewThreadLink(search ?? "")).toEqual({
      ok: true,
      value: {
        kind: "new",
        prompt: { text: "Fix the bug & add tests = done?", hiddenCharacters: 0 },
        repository: {
          host: "github.com",
          path: "pingdotgg/t3code",
          url: "https://github.com/pingdotgg/t3code",
        },
        provider: "codex",
        model: null,
      },
    });
  });
});

describe("stepPendingPromptLink", () => {
  const waiting = "repo=t3tools%2Ft3code";

  it("holds a link on its screen until its target is ready, then resolves it once", () => {
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: false })).toEqual({
      pending: waiting,
      resolve: null,
    });
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: true })).toEqual({
      pending: null,
      resolve: waiting,
    });
  });
});

describe("linkedThreadDraftAction", () => {
  it("asks before replacing a draft that holds attachments, even with no or matching text", () => {
    expect(linkedThreadDraftAction("   ", "Hello", false)).toBe("fill");
    expect(linkedThreadDraftAction("Hello", "Hello", false)).toBe("keep");
    expect(linkedThreadDraftAction("", "Hello", true)).toBe("ask");
    expect(linkedThreadDraftAction("Hello", "Hello", true)).toBe("ask");
  });
});

describe("linkedPromptDraft", () => {
  const reference = {
    title: "LR parsing · Items",
    url: "learningapps://open/learn-lr-game",
    details: [
      { name: "lesson", value: "3" },
      { name: "stack", value: "E + n" },
    ],
  };

  it("leaves a plain prompt alone", () => {
    expect(linkedPromptDraft({ text: "Fix it", hiddenCharacters: 0 }, "Learning")).toEqual({
      text: "Fix it",
      record: null,
    });
  });

  it("puts the reference chip and one space in front of the prompt", () => {
    const { text, record } = linkedPromptDraft(
      { text: "Why?", hiddenCharacters: 0, reference },
      "Learning",
    );
    expect(record).toMatchObject({
      kind: "app-reference",
      label: "LR parsing · Items",
      app: "Learning",
      url: "learningapps://open/learn-lr-game",
      details: reference.details,
    });
    expect(record?.contextId).toMatch(/^app-reference_[0-9a-f]{16}$/);
    expect(text).toBe(
      `[LR parsing · Items](t3-context://v1/app-reference/${record?.contextId}) Why?`,
    );
    expect(collectComposerContextReferences(text).map((ref) => ref.contextId)).toEqual([
      record?.contextId,
    ]);
  });

  it("drafts just the chip for a reference-only link, ready to type after", () => {
    const parsed = parseThreadLinkPrompt(`?ref=${encodeURIComponent('{"title":"Items"}')}`);
    if (!parsed.ok || parsed.value === null) throw new Error("expected a reference");
    const { text, record } = linkedPromptDraft(parsed.value, null);
    expect(record?.app).toBeNull();
    expect(text.endsWith(") ")).toBe(true);
  });

  it("gives the same reference the same chip, and a different one another", () => {
    const id = (app: string | null, title = reference.title) =>
      linkedPromptDraft({ text: "", hiddenCharacters: 0, reference: { ...reference, title } }, app)
        .record?.contextId;
    expect(id("Learning")).toBe(id("Learning"));
    expect(id("Learning")).not.toBe(id("Learning", "LR parsing · Goto"));
    expect(id("Learning")).not.toBe(id(null));
  });
});
