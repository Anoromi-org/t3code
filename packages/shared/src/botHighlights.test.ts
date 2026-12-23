import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  botHighlightId,
  doesCitationMatchBotHighlight,
  extractBotHighlights,
  findCitedBotHighlightIndices,
  latestRunOpenBotHighlights,
  openBotHighlights,
  parseBotHighlights,
  stripBotMarkers,
} from "./botHighlights.ts";

describe("botHighlights", () => {
  it("fast-paths plain messages with no markers", () => {
    const parsed = parseBotHighlights("All checks passed on main.");
    expect(parsed.hadMarkers).toBe(false);
    expect(parsed.highlights).toEqual([]);
    expect(parsed.segments).toEqual([{ kind: "plain", text: "All checks passed on main." }]);
  });

  it("extracts multiple highlighted blocks with nested markdown", () => {
    const input = [
      "Routine status: CI finished.",
      "",
      "<!-- t3:highlight -->",
      "## Merge decision needed",
      "- PR #412 is ready for **prod**",
      "- Includes `db/migrations/042.sql`",
      "<!-- /t3:highlight -->",
      "",
      "Other threads are still running.",
      "",
      "<!-- t3:highlight -->",
      "Confirm whether we should bump [the SDK](https://example.com) major version.",
      "<!-- /t3:highlight -->",
    ].join("\n");

    const parsed = parseBotHighlights(input);
    expect(parsed.hadMarkers).toBe(true);
    expect(parsed.highlights).toHaveLength(2);
    expect(parsed.highlights[0]).toMatchObject({
      index: 0,
      snippet: "Merge decision needed PR #412 is ready for prod Includes db/migrations/042.sql",
    });
    expect(parsed.highlights[1]).toMatchObject({
      index: 1,
      snippet: "Confirm whether we should bump the SDK major version.",
    });
    expect(parsed.segments.map((segment) => segment.kind)).toEqual([
      "plain",
      "highlight",
      "plain",
      "highlight",
    ]);
  });

  it("handles an unclosed highlight tag gracefully to end of message", () => {
    const input = "Status update.\n\n<!-- t3:highlight -->\nStill streaming this blocker...";
    const parsed = parseBotHighlights(input);
    expect(parsed.highlights).toHaveLength(1);
    expect(parsed.highlights[0]?.text).toBe("Still streaming this blocker...");
    expect(parsed.segments.map((segment) => segment.kind)).toEqual(["plain", "highlight"]);
  });

  it("strips legacy <!-- t3:item ... --> markers cleanly in both plain and highlighted text", () => {
    const input = [
      '<!-- t3:item priority="high" title="Old card" -->',
      "Legacy update paragraph.",
      "",
      "<!-- t3:highlight -->",
      '<!-- t3:item priority="low" -->',
      "Actual decision needed here.",
      "<!-- /t3:highlight -->",
    ].join("\n");

    const parsed = parseBotHighlights(input);
    expect(parsed.hadMarkers).toBe(true);
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0]).toEqual({ kind: "plain", text: "Legacy update paragraph." });
    expect(parsed.highlights).toHaveLength(1);
    expect(parsed.highlights[0]?.text).toBe("Actual decision needed here.");
    expect(stripBotMarkers(input)).not.toContain("t3:item");
    expect(stripBotMarkers(input)).not.toContain("t3:highlight");
  });

  it("ignores markers inside inline code spans and fenced code blocks", () => {
    const input = [
      "Use `<!-- t3:highlight -->` to mark blockers:",
      "",
      "```markdown",
      "<!-- t3:highlight -->",
      "Example inside fence",
      "<!-- /t3:highlight -->",
      "```",
      "",
      "<!-- t3:highlight -->",
      "Real highlight outside code.",
      "<!-- /t3:highlight -->",
    ].join("\n");

    const parsed = parseBotHighlights(input);
    expect(parsed.highlights).toHaveLength(1);
    expect(parsed.highlights[0]?.text).toBe("Real highlight outside code.");
    expect(parsed.segments[0]?.text).toContain("`<!-- t3:highlight -->`");
    expect(parsed.segments[0]?.text).toContain("Example inside fence");
    expect(stripBotMarkers(input)).toContain("`<!-- t3:highlight -->`");
    expect(stripBotMarkers(input)).toContain("Example inside fence");
  });

  it("ignores empty highlight blocks and stray closing markers", () => {
    const input =
      "<!-- /t3:highlight -->Hello\n<!-- t3:highlight -->   \n<!-- /t3:highlight -->\nWorld";
    const parsed = parseBotHighlights(input);
    expect(parsed.highlights).toEqual([]);
    expect(parsed.segments).toEqual([{ kind: "plain", text: "Hello\n\nWorld" }]);
  });

  it("handles nested duplicate opening tags without dropping content", () => {
    const input =
      "<!-- t3:highlight -->First line\n<!-- t3:highlight -->Second line<!-- /t3:highlight -->";
    const highlights = extractBotHighlights(input);
    expect(highlights).toHaveLength(1);
    expect(highlights[0]?.text).toContain("First line");
    expect(highlights[0]?.text).toContain("Second line");
    expect(highlights[0]?.text).not.toContain("t3:highlight");
  });

  it("matches citations inside, equal to, or spanning a highlight block without false positives", () => {
    const highlight = "- PR #412 is ready for **prod**\n- Confirm rollout window for EU cluster";
    expect(doesCitationMatchBotHighlight("PR #412 is ready for prod", highlight)).toBe(true);
    expect(
      doesCitationMatchBotHighlight(
        "Unrelated intro\nConfirm rollout window for EU cluster\nTrailing note",
        highlight,
      ),
    ).toBe(true);
    expect(doesCitationMatchBotHighlight("Routine status: CI finished.", highlight)).toBe(false);
    expect(doesCitationMatchBotHighlight("   ", highlight)).toBe(false);
  });

  it("filters open and latest-run highlights", () => {
    const now = DateTime.makeUnsafe("2026-04-10T10:00:00.000Z");
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const highlights: ReadonlyArray<OrchestrationV2BotHighlight> = [
      {
        id: botHighlightId(MessageId.make("m1"), 0),
        messageId: MessageId.make("m1"),
        runId: run1,
        index: 0,
        snippet: "Old open",
        createdAt: now,
      },
      {
        id: botHighlightId(MessageId.make("m2"), 0),
        messageId: MessageId.make("m2"),
        runId: run2,
        index: 0,
        snippet: "Resolved item",
        createdAt: now,
        resolvedAt: now,
      },
      {
        id: botHighlightId(MessageId.make("m2"), 1),
        messageId: MessageId.make("m2"),
        runId: run2,
        index: 1,
        snippet: "New open",
        createdAt: now,
      },
    ];
    expect(openBotHighlights({ highlights }).map((h) => h.id)).toEqual(["m1#h0", "m2#h1"]);
    expect(latestRunOpenBotHighlights({ highlights }, run2).map((h) => h.id)).toEqual(["m2#h1"]);
    expect(latestRunOpenBotHighlights({ highlights }, RunId.make("run-3"))).toEqual([]);
  });

  it("preserves identifiers, globs, and code spans in plain text snippets and strips legacy markers containing '>'", () => {
    const parsed = parseBotHighlights(
      "<!-- t3:highlight -->Rotate `staging_db_key` in `~/ops/*.sql` for **v2_db**?<!-- /t3:highlight -->",
    );
    expect(parsed.highlights[0]?.snippet).toBe("Rotate staging_db_key in ~/ops/*.sql for v2_db?");
    const legacy = '<!-- t3:item priority="high" title="Migrate v1 -> v2" -->\nCheck rollout.';
    expect(stripBotMarkers(legacy)).toBe("Check rollout.");
    expect(parseBotHighlights(legacy).segments).toEqual([
      { kind: "plain", text: "Check rollout." },
    ]);
  });

  it("never drops image-only highlighted blocks from rendered segments", () => {
    const input = "Intro.\n\n<!-- t3:highlight -->\n![](chart.png)\n<!-- /t3:highlight -->";
    const parsed = parseBotHighlights(input);
    expect(parsed.highlights).toHaveLength(1);
    expect(parsed.highlights[0]?.snippet).toBe("Highlighted image");
    expect(parsed.segments).toEqual([
      { kind: "plain", text: "Intro." },
      {
        kind: "highlight",
        index: 0,
        text: "![](chart.png)",
        snippet: "Highlighted image",
        matchText: "",
      },
    ]);
  });

  it("disambiguates citations across plain prose and multiple highlights using prefix, suffix, and offset", () => {
    const message = [
      "Routine staging status: everything else is green.",
      "",
      "<!-- t3:highlight -->",
      "Approve release A with `DB_ID`?",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Approve release B for staging?",
      "<!-- /t3:highlight -->",
    ].join("\n");

    // Citing "Approve" in highlight 0 must NOT resolve highlight 1.
    const citeA = findCitedBotHighlightIndices(message, {
      text: "Approve",
      prefix: "",
      suffix: " release A with DB_ID?",
      start: 50,
      end: 57,
    });
    expect([...citeA]).toEqual([0]);

    // Citing "staging" in the unhighlighted opening sentence resolves zero highlights.
    const citePlain = findCitedBotHighlightIndices(message, {
      text: "staging",
      prefix: "Routine ",
      suffix: " status:",
      start: 8,
      end: 15,
    });
    expect([...citePlain]).toEqual([]);

    // Citing inline-code identifier with underscore matches highlight 0 symmetrically.
    const citeCode = findCitedBotHighlightIndices(message, {
      text: "DB_ID",
      prefix: "Approve release A with ",
      suffix: "?",
      start: 73,
      end: 78,
    });
    expect([...citeCode]).toEqual([0]);
    expect(doesCitationMatchBotHighlight("DB_ID", "Approve release A with `DB_ID`?")).toBe(true);

    // Escaped markdown and HTML entities in plain prose must NOT clear a highlight with the same word.
    const escapedMessage = [
      "Routine: DB\\_ID &amp; value",
      "",
      "<!-- t3:highlight -->",
      "Rotate DB_ID now",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(escapedMessage, {
        text: "DB_ID",
        prefix: "Routine: ",
        suffix: " & value",
        start: 9,
        end: 14,
      }),
    ]).toEqual([]);
  });
});
