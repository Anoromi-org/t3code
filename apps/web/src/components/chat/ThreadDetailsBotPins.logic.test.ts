import { MessageId, NodeId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { resolveBotPinJumpTarget } from "./ThreadDetailsBotPins.logic";

function assistantRow(
  id: string,
  runId: RunId,
  createdAt: string,
): Extract<MessagesTimelineRow, { kind: "message" }> {
  return {
    kind: "message",
    id,
    createdAt,
    message: {
      id: MessageId.make(id),
      role: "assistant",
      text: `Reply ${id}`,
      createdAt,
      updatedAt: createdAt,
      runId,
      streaming: false,
    },
    showAssistantMeta: true,
    showAssistantCopyButton: true,
    assistantCopyStreaming: false,
  };
}

function userRow(id: string, createdAt: string): Extract<MessagesTimelineRow, { kind: "message" }> {
  return {
    kind: "message",
    id,
    createdAt,
    message: {
      id: MessageId.make(id),
      role: "user",
      text: `Prompt ${id}`,
      createdAt,
      updatedAt: createdAt,
      runId: null,
      streaming: false,
    },
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  };
}

describe("resolveBotPinJumpTarget", () => {
  const run1 = RunId.make("run:1");
  const run2 = RunId.make("run:2");
  const run3 = RunId.make("run:3");
  const rows: ReadonlyArray<MessagesTimelineRow> = [
    userRow("u1", "2026-12-14T10:00:00.000Z"),
    assistantRow("a1-commentary", run1, "2026-12-14T10:00:05.000Z"),
    assistantRow("a1-final", run1, "2026-12-14T10:00:20.000Z"),
    userRow("u2", "2026-12-14T11:00:00.000Z"),
    assistantRow("a2-final", run2, "2026-12-14T11:00:15.000Z"),
  ];
  const entries: ReadonlyArray<TimelineEntry> = [
    {
      kind: "message",
      id: "a1-commentary",
      createdAt: "2026-12-14T10:00:05.000Z",
      message: (rows[1] as Extract<MessagesTimelineRow, { kind: "message" }>).message,
    },
    {
      kind: "message",
      id: "a1-final",
      createdAt: "2026-12-14T10:00:20.000Z",
      message: (rows[2] as Extract<MessagesTimelineRow, { kind: "message" }>).message,
    },
    {
      kind: "message",
      id: "a2-final",
      createdAt: "2026-12-14T11:00:15.000Z",
      message: (rows[4] as Extract<MessagesTimelineRow, { kind: "message" }>).message,
    },
  ];

  it("resolves a run-anchored pin to the final visible assistant message of that run", () => {
    expect(
      resolveBotPinJumpTarget({
        request: { runId: run1, createdAtMs: Date.parse("2026-12-14T10:00:10.000Z") },
        entries,
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 2, rowId: "a1-final" });
  });

  it("resolves an explicit messageId directly even when multiple messages share a run", () => {
    expect(
      resolveBotPinJumpTarget({
        request: {
          messageId: MessageId.make("a1-commentary"),
          createdAtMs: Date.parse("2026-12-14T10:00:10.000Z"),
        },
        entries,
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 1, rowId: "a1-commentary" });
  });

  it("detects folded entries so the timeline expands their fold before scrolling", () => {
    const attemptId = RunAttemptId.make("attempt:superseded");
    const foldedEntry: TimelineEntry = {
      kind: "message",
      id: "a3-folded",
      createdAt: "2026-12-14T12:00:05.000Z",
      attempt: {
        id: attemptId,
        runId: run3,
        attemptOrdinal: 1,
        rootNodeId: NodeId.make("node:attempt-1"),
        status: "superseded",
        completedAt: DateTime.makeUnsafe("2026-12-14T12:00:05.000Z"),
      },
      message: {
        id: MessageId.make("a3-folded"),
        role: "assistant",
        text: "Folded reply",
        createdAt: "2026-12-14T12:00:05.000Z",
        updatedAt: "2026-12-14T12:00:05.000Z",
        runId: run3,
        streaming: false,
      },
    };
    expect(
      resolveBotPinJumpTarget({
        request: { runId: run3, createdAtMs: Date.parse("2026-12-14T12:00:05.000Z") },
        entries: [...entries, foldedEntry],
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "folded", entryId: "a3-folded", attemptId });
  });

  it("resolves legacy pins without runId/messageId via containing run entries or closest timestamp", () => {
    expect(
      resolveBotPinJumpTarget({
        request: { createdAtMs: Date.parse("2026-12-14T10:00:12.000Z") },
        entries,
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 2, rowId: "a1-final" });

    // Even when entries metadata is absent, falls back to closest assistant message by createdAt.
    expect(
      resolveBotPinJumpTarget({
        request: { createdAtMs: Date.parse("2026-12-14T11:00:10.000Z") },
        entries: [],
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 4, rowId: "a2-final" });
  });

  it("requests history paging for unloaded anchors or older legacy timestamps, then falls back cleanly", () => {
    expect(
      resolveBotPinJumpTarget({
        request: { runId: run3, createdAtMs: Date.parse("2026-12-14T09:00:00.000Z") },
        entries,
        rows,
        canLoadMoreHistory: true,
      }),
    ).toEqual({ status: "unloaded" });

    expect(
      resolveBotPinJumpTarget({
        request: { createdAtMs: Date.parse("2026-12-14T09:00:00.000Z") },
        entries: [],
        rows,
        canLoadMoreHistory: true,
      }),
    ).toEqual({ status: "unloaded" });

    expect(
      resolveBotPinJumpTarget({
        request: { runId: run3, createdAtMs: Date.parse("2026-12-14T09:00:00.000Z") },
        entries,
        rows,
        canLoadMoreHistory: false,
      }),
    ).toEqual({ status: "found", rowIndex: 1, rowId: "a1-commentary" });
  });
});
