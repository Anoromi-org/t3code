import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotTriageItem,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  botTriageCardMessageId,
  botTriageCardSourceMessageId,
  botTriageCardTurnItemId,
  botTriageFeedFilter,
  botTriageOutputTurnItemId,
  formatBotTriagePreview,
  hasBotTriageMarkers,
  orderBotTriageQueue,
  parseBotTriageSections,
  resolveBotTriageSectionMarkdown,
  splitBotTriageMessage,
  withoutHiddenRuns,
} from "./botTriage.ts";

describe("parseBotTriageSections", () => {
  it("splits a digest at its markers and keeps each section's priority", () => {
    const text = [
      "Morning digest.",
      '<!-- t3:item priority="low" title="CI is green" -->',
      "### 1. Status",
      "All checks pass.",
      "---",
      '<!-- t3:item priority="high" title="Decide ENG-9410 next step" -->',
      "### 2. Dry run",
      "Option 1 or option 2?",
      '<!-- t3:item priority="urgent" -->',
      "## Council update",
      "Notes were posted. More later.",
    ].join("\n");
    expect(
      parseBotTriageSections(text).map(({ sectionIndex, priority, title, text: body }) => ({
        sectionIndex,
        priority,
        title,
        body,
      })),
    ).toEqual([
      {
        sectionIndex: 0,
        priority: "low",
        title: "CI is green",
        body: "### 1. Status\nAll checks pass.",
      },
      {
        sectionIndex: 1,
        priority: "high",
        title: "Decide ENG-9410 next step",
        body: "### 2. Dry run\nOption 1 or option 2?",
      },
      {
        sectionIndex: 2,
        priority: "medium",
        title: "Council update",
        body: "## Council update\nNotes were posted. More later.",
      },
    ]);
    expect(splitBotTriageMessage(text).lead).toBe("Morning digest.");
  });

  it("makes a message without markers one medium item titled from its opening", () => {
    expect(parseBotTriageSections("**Nothing new.** Watching 3 threads.")).toMatchObject([
      { sectionIndex: 0, priority: "medium", title: "Nothing new." },
    ]);
    expect(parseBotTriageSections("  ")).toEqual([]);
  });

  it("resolves section markdown with optional lead text and formats bounded previews", () => {
    const text = [
      "Morning summary.",
      '<!-- t3:item priority="low" title="Status" -->',
      "### Status\nAll green.",
      '<!-- t3:item priority="high" title="Action" -->',
      "### Action\nApprove deploy.",
    ].join("\n");
    expect(resolveBotTriageSectionMarkdown(text, 1, true)).toBe(
      "Morning summary.\n\n### Action\nApprove deploy.",
    );
    expect(resolveBotTriageSectionMarkdown(text, 0, false)).toBe("### Status\nAll green.");
    expect(resolveBotTriageSectionMarkdown(text, 9, false)).toBeNull();
    expect(resolveBotTriageSectionMarkdown("Plain update.", 0, true)).toBe("Plain update.");
    expect(formatBotTriagePreview("  # Heading\nBody  ")).toBe("# Heading\nBody");
    expect(formatBotTriagePreview("a".repeat(2000)).length).toBeLessThanOrEqual(1_200);
    expect(botTriageCardTurnItemId("msg:1#0")).toBe("triage-card:msg:1#0");
    expect(botTriageOutputTurnItemId(TurnItemId.make("tool:html-1"))).toBe(
      "triage-card:output:tool:html-1",
    );
    expect(botTriageCardMessageId("msg:1#0")).toBe("triage-card:msg:1#0");
    expect(botTriageCardSourceMessageId("triage-card:msg:1#0")).toBe("msg:1");
    expect(botTriageCardSourceMessageId("msg:1")).toBeNull();
  });
});

describe("orderBotTriageQueue", () => {
  const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 16, 9, minute));
  const item = (
    id: string,
    priority: OrchestrationV2BotTriageItem["priority"],
    status: OrchestrationV2BotTriageItem["status"],
    createdMinute: number,
  ): OrchestrationV2BotTriageItem => ({
    id,
    messageId: MessageId.make(`msg:${id}`),
    sectionIndex: 0,
    priority,
    title: id,
    excerpt: "",
    status,
    createdAt: at(createdMinute),
    updatedAt: at(createdMinute),
  });

  it("orders waiting items by priority, oldest first, and leaves shown items out", () => {
    const ordered = orderBotTriageQueue([
      item("new-high", "high", "waiting", 5),
      item("old-low", "low", "waiting", 1),
      item("shown-high", "high", "shown", 0),
      item("old-high", "high", "waiting", 2),
      item("medium", "medium", "waiting", 4),
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual(["old-high", "new-high", "medium", "old-low"]);
  });
});

describe("botTriageFeedFilter", () => {
  const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 16, 9, 0));
  const item = (
    runId: string,
    sectionIndex: number,
    status: OrchestrationV2BotTriageItem["status"],
  ): OrchestrationV2BotTriageItem => ({
    id: `msg:${runId}#${sectionIndex}`,
    messageId: MessageId.make(`msg:${runId}`),
    runId: RunId.make(runId),
    sectionIndex,
    priority: "medium",
    title: "Topic",
    excerpt: "",
    status,
    createdAt: at,
    updatedAt: at,
  });
  const run = (id: string, ordinal: number, status: "running" | "completed" | "failed") => ({
    id: RunId.make(id),
    ordinal,
    status,
    userMessageId: MessageId.make(`prompt:${id}`),
  });
  const prompt = (id: string, createdBy: "user" | "agent") => ({
    item: {
      type: "user_message",
      runId: RunId.make(id),
      createdBy,
      messageId: MessageId.make(`prompt:${id}`),
    },
  });
  const notification = (id: string) => ({
    item: { type: "notification", runId: RunId.make(id) },
  });
  const bot = (items: ReadonlyArray<OrchestrationV2BotTriageItem>) => ({
    instructions: "",
    subscription: { kind: "none" as const },
    watchedThreadIds: [],
    ignoredThreadIds: [],
    triageQueueEnabled: true,
    triageItems: items,
    triageLastRunId: RunId.make("waiting"),
  });

  it("holds back waiting wakes and wakes not yet queued, never opened, failed or user runs", () => {
    const filter = botTriageFeedFilter(
      bot([
        item("legacy-run-is-unqueued", 0, "shown"),
        item("partly-shown", 0, "shown"),
        item("partly-shown", 1, "waiting"),
        item("waiting", 0, "waiting"),
      ]),
      {
        runs: [
          run("opened-wake", 1, "completed"),
          run("partly-shown", 2, "completed"),
          run("waiting", 3, "completed"),
          run("user-reply", 4, "completed"),
          run("arriving-wake", 5, "completed"),
          run("answering-wake", 6, "running"),
          run("failed-wake", 7, "failed"),
        ],
        visibleTurnItems: [
          prompt("opened-wake", "agent"),
          prompt("partly-shown", "agent"),
          prompt("waiting", "agent"),
          prompt("user-reply", "user"),
          prompt("arriving-wake", "agent"),
          prompt("answering-wake", "agent"),
          prompt("failed-wake", "agent"),
        ],
      },
    );
    expect([...(filter?.hiddenRunIds ?? [])].toSorted()).toEqual([
      "answering-wake",
      "arriving-wake",
      "waiting",
    ]);
    expect([...(filter?.waitingItemIds ?? [])].toSorted()).toEqual([
      "msg:partly-shown#1",
      "msg:waiting#0",
    ]);
  });

  it("leaves the feed alone when the queue is off", () => {
    expect(
      botTriageFeedFilter(
        { ...bot([item("waiting", 0, "waiting")]), triageQueueEnabled: false },
        null,
      ),
    ).toBeNull();
  });

  it("gives back the same sets while nothing they hold changes", () => {
    const config = bot([item("waiting", 0, "waiting")]);
    const projection = {
      runs: [run("waiting", 1, "completed"), run("answering-wake", 2, "running")],
      visibleTurnItems: [prompt("answering-wake", "agent")],
    };
    const first = botTriageFeedFilter(config, projection);
    expect(botTriageFeedFilter(config, { ...projection })).toBe(first);
    const answered = botTriageFeedFilter(config, {
      ...projection,
      runs: [run("waiting", 1, "completed"), run("answering-wake", 2, "completed")],
    });
    expect(answered).toBe(first);
    const ingested = botTriageFeedFilter(
      { ...config, triageLastRunId: RunId.make("answering-wake") },
      {
        ...projection,
        runs: [run("waiting", 1, "completed"), run("answering-wake", 2, "completed")],
      },
    );
    expect([...(ingested?.hiddenRunIds ?? [])]).toEqual(["waiting"]);

    // Suppressed runs stay hidden even when triageItems is empty, with stable WeakMap caching.
    const emptyConfig = bot([]);
    const suppressedProjection = {
      runs: [{ ...run("suppressed-wake", 1, "completed"), triageSuppressed: true as const }],
      visibleTurnItems: [],
    };
    const suppressedFirst = botTriageFeedFilter(emptyConfig, suppressedProjection);
    expect([...(suppressedFirst?.hiddenRunIds ?? [])]).toEqual(["suppressed-wake"]);
    expect(botTriageFeedFilter(emptyConfig, { ...suppressedProjection })).toBe(suppressedFirst);
  });

  it("hides live notification wakes only when items are waiting, never user runs or caught-up wakes", () => {
    const waitingConfig = bot([item("waiting", 0, "waiting")]);
    const queuedProjection = {
      runs: [
        run("waiting", 1, "completed"),
        run("user-with-notif", 2, "running"),
        run("notif-running", 3, "running"),
        run("notif-arriving", 4, "completed"),
      ],
      visibleTurnItems: [
        prompt("waiting", "agent"),
        prompt("user-with-notif", "user"),
        notification("user-with-notif"),
        notification("notif-running"),
        notification("notif-arriving"),
      ],
    };
    const queuedFilter = botTriageFeedFilter(waitingConfig, queuedProjection);
    expect([...(queuedFilter?.hiddenRunIds ?? [])].toSorted()).toEqual([
      "notif-arriving",
      "notif-running",
      "waiting",
    ]);
    // Stable WeakMap reference while notification wake transitions from running to un-ingested completed.
    expect(
      botTriageFeedFilter(waitingConfig, {
        ...queuedProjection,
        runs: [
          run("waiting", 1, "completed"),
          run("user-with-notif", 2, "running"),
          run("notif-running", 3, "completed"),
          run("notif-arriving", 4, "completed"),
        ],
      }),
    ).toBe(queuedFilter);

    // Caught-up bot threads do not hide live/un-ingested wakes (avoiding flash/flicker on 1-card wakes).
    const caughtUpConfig = bot([]);
    const caughtUpProjection = {
      runs: [
        { ...run("old-suppressed", 1, "completed"), triageSuppressed: true as const },
        run("live-notif-wake", 2, "running"),
        run("live-agent-wake", 3, "running"),
      ],
      visibleTurnItems: [notification("live-notif-wake"), prompt("live-agent-wake", "agent")],
    };
    const caughtUpFirst = botTriageFeedFilter(caughtUpConfig, caughtUpProjection);
    expect([...(caughtUpFirst?.hiddenRunIds ?? [])]).toEqual(["old-suppressed"]);
    expect(botTriageFeedFilter(caughtUpConfig, { ...caughtUpProjection })).toBe(caughtUpFirst);

    // A wake steered by a human stays visible even while waiting items exist.
    const steeredWakeProjection = {
      runs: [run("r0", 1, "completed"), run("steered-wake", 2, "running")],
      visibleTurnItems: [
        prompt("steered-wake", "agent"),
        {
          item: {
            type: "user_message",
            runId: RunId.make("steered-wake"),
            messageId: MessageId.make("m:human-steer"),
            createdBy: "user" as const,
          },
        },
      ],
    };
    const steeredFilter = botTriageFeedFilter(waitingConfig, steeredWakeProjection);
    expect(steeredFilter?.hiddenRunIds.has(RunId.make("steered-wake"))).toBe(false);
  });

  it("preserves image-only sections with a fallback title and matches marker whitespace", () => {
    const sections = parseBotTriageSections(
      [
        '<!--  t3:item priority="high" title="First" -->',
        "Topic one",
        "<!-- t3:item -->",
        "![Architecture diagram](/tmp/arch.png)",
        "<!-- t3:item -->",
        "![](/tmp/raw.png)",
      ].join("\n"),
    );
    expect(sections.map((section) => [section.sectionIndex, section.title])).toEqual([
      [0, "First"],
      [1, "Architecture diagram"],
      [2, "Image"],
    ]);
    expect(hasBotTriageMarkers('<!--  t3:item priority="high" -->\nBody')).toBe(true);
    expect(hasBotTriageMarkers("Mentions `<!-- t3:item` without closing")).toBe(false);
  });
});

describe("withoutHiddenRuns", () => {
  const row = (id: string, runId: string | null): OrchestrationV2ProjectedTurnItem => {
    const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 16, 9, 0));
    return {
      position: 0,
      visibility: "local",
      sourceThreadId: ThreadId.make("thread"),
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId: ThreadId.make("thread"),
        runId: runId === null ? null : RunId.make(runId),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "command_execution",
        input: "vp check",
        output: "ok",
        exitCode: 0,
      },
    };
  };
  const rows = [row("a", "shown-run"), row("b", "held-run"), row("c", null)];

  // The timeline projection reuses its entries only when it gets the same rows array back.
  it("returns the same filtered rows for the same rows and hidden runs", () => {
    const first = withoutHiddenRuns(rows, new Set([RunId.make("held-run")]));
    expect(first.map((entry) => entry.sourceItemId)).toEqual(["a", "c"]);
    expect(withoutHiddenRuns(rows, new Set([RunId.make("held-run")]))).toBe(first);
    expect(withoutHiddenRuns([...rows], new Set([RunId.make("held-run")]))).not.toBe(first);
    expect(withoutHiddenRuns(rows, new Set([RunId.make("gone-run")]))).toBe(rows);
    expect(withoutHiddenRuns(rows, null)).toBe(rows);
  });
});
