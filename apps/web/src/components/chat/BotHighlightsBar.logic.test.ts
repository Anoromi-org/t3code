import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  computeNewerHighlightStep,
  computeNextHighlightAfterDismiss,
  computeOlderHighlightStep,
  orderBotHighlightsNewestFirst,
  resolveActiveHighlightIndex,
  resolveBotHighlightJumpTarget,
} from "./BotHighlightsBar.logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { TimelineEntry } from "../../session-logic";

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 20, 10, minute));

const makeHighlight = (id: string, minute: number, index = 0): OrchestrationV2BotHighlight => ({
  id,
  messageId: MessageId.make(`msg-${minute}`),
  runId: RunId.make(`run-${minute}`),
  index,
  snippet: `Snippet ${id}`,
  createdAt: at(minute),
});

describe("BotHighlightsBar.logic", () => {
  it("orders highlights newest-first, using index descending within the same timestamp", () => {
    const h1 = makeHighlight("m1#0", 1, 0);
    const h2a = makeHighlight("m2#0", 2, 0);
    const h2b = makeHighlight("m2#1", 2, 1);
    const h3 = makeHighlight("m3#0", 3, 0);

    const ordered = orderBotHighlightsNewestFirst([h1, h2a, h3, h2b]);
    expect(ordered.map((h) => h.id)).toEqual(["m3#0", "m2#1", "m2#0", "m1#0"]);
  });

  it("steps older from unstepped -> newest (1/N) -> older (2/N) -> ... -> wraps to 1/N", () => {
    const ordered = orderBotHighlightsNewestFirst([
      makeHighlight("oldest", 1),
      makeHighlight("middle", 2),
      makeHighlight("newest", 3),
    ]);

    expect(computeOlderHighlightStep([], null)).toEqual({ kind: "none" });
    expect(computeOlderHighlightStep(ordered, null)).toEqual({
      kind: "highlight",
      highlight: ordered[0],
      index: 0,
    });
    expect(computeOlderHighlightStep(ordered, "newest")).toEqual({
      kind: "highlight",
      highlight: ordered[1],
      index: 1,
    });
    expect(computeOlderHighlightStep(ordered, "middle")).toEqual({
      kind: "highlight",
      highlight: ordered[2],
      index: 2,
    });
    // Wraps cleanly back to newest (1/N) after the oldest highlight.
    expect(computeOlderHighlightStep(ordered, "oldest")).toEqual({
      kind: "highlight",
      highlight: ordered[0],
      index: 0,
    });
  });

  it("steps newer toward bottom and returns to bottom past the newest highlight", () => {
    const ordered = orderBotHighlightsNewestFirst([
      makeHighlight("oldest", 1),
      makeHighlight("middle", 2),
      makeHighlight("newest", 3),
    ]);

    expect(computeNewerHighlightStep([], null)).toEqual({ kind: "none" });
    expect(computeNewerHighlightStep(ordered, null)).toEqual({ kind: "bottom" });
    expect(computeNewerHighlightStep(ordered, "oldest")).toEqual({
      kind: "highlight",
      highlight: ordered[1],
      index: 1,
    });
    expect(computeNewerHighlightStep(ordered, "middle")).toEqual({
      kind: "highlight",
      highlight: ordered[0],
      index: 0,
    });
    // Past newest returns to bottom of the chat.
    expect(computeNewerHighlightStep(ordered, "newest")).toEqual({ kind: "bottom" });
  });

  it("computes the next open highlight to auto-advance to after dismiss", () => {
    const ordered = orderBotHighlightsNewestFirst([
      makeHighlight("oldest", 1),
      makeHighlight("middle", 2),
      makeHighlight("newest", 3),
    ]);

    expect(computeNextHighlightAfterDismiss(ordered, "newest")?.id).toBe("middle");
    expect(computeNextHighlightAfterDismiss(ordered, "middle")?.id).toBe("oldest");
    expect(computeNextHighlightAfterDismiss(ordered, "oldest")?.id).toBe("middle");
    expect(computeNextHighlightAfterDismiss([ordered[0]!], "newest")).toBeNull();

    // When another client concurrently resolved "middle" during the await, skip straight to "oldest".
    expect(computeNextHighlightAfterDismiss(ordered, "newest", [ordered[2]!])?.id).toBe("oldest");
    // When all remaining highlights were concurrently resolved, return null.
    expect(computeNextHighlightAfterDismiss(ordered, "newest", [])).toBeNull();
  });

  it("resolves active highlight index or null when absent/cleared", () => {
    const ordered = orderBotHighlightsNewestFirst([
      makeHighlight("oldest", 1),
      makeHighlight("newest", 2),
    ]);

    expect(resolveActiveHighlightIndex(ordered, null)).toBeNull();
    expect(resolveActiveHighlightIndex(ordered, "missing")).toBeNull();
    expect(resolveActiveHighlightIndex(ordered, "newest")).toBe(0);
    expect(resolveActiveHighlightIndex(ordered, "oldest")).toBe(1);
  });

  it("pages earlier history before falling back to another loaded message from the same run", () => {
    const runId = RunId.make("run-shared");
    const laterMessageId = MessageId.make("msg-later");
    const deferredMessageId = MessageId.make("msg-earlier-deferred");
    const laterMessage = {
      id: laterMessageId,
      role: "assistant" as const,
      text: "Final summary",
      runId,
      createdAt: "2026-12-20T10:05:00.000Z",
      updatedAt: "2026-12-20T10:05:00.000Z",
      streaming: false,
    };
    const laterRow: MessagesTimelineRow = {
      kind: "message",
      id: laterMessageId,
      createdAt: "2026-12-20T10:05:00.000Z",
      message: laterMessage,
      showAssistantMeta: true,
      assistantMetaBelow: false,
      showAssistantCopyButton: true,
      assistantCopyStreaming: false,
    };
    const entries: ReadonlyArray<TimelineEntry> = [
      {
        id: laterMessageId,
        kind: "message",
        createdAt: "2026-12-20T10:05:00.000Z",
        message: laterMessage,
      },
    ];

    expect(
      resolveBotHighlightJumpTarget({
        request: {
          messageId: deferredMessageId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 20, 10, 4),
        },
        entries,
        rows: [laterRow],
        canLoadMoreHistory: true,
      }),
    ).toEqual({ status: "unloaded" });

    // Once history is exhausted, falls back to the loaded message from the same run.
    expect(
      resolveBotHighlightJumpTarget({
        request: {
          messageId: deferredMessageId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 20, 10, 4),
        },
        entries,
        rows: [laterRow],
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 0, rowId: laterMessageId });
  });
});
