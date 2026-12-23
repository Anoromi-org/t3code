import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  botHighlightId,
  buildBotHighlightCitationFromMarkdown,
  buildBotHighlightCitationFromSnippet,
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

  it("matches citations across markdown links, nested bold/italic, inline code symbols, lists, tables, file chips, and Reply builders", () => {
    const threadRef = {
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
    };
    const messageId = MessageId.make("msg-rich");
    const richMessage = [
      "Routine summary: see `apps/web/src/other.ts:10` for context.",
      "",
      "<!-- t3:highlight -->",
      "Check [docs (v2)](https://en.wikipedia.org/wiki/Foo_(bar)) and **Settings → *Providers*** with `**raw**`, `a*b*c`, and `C:\\dir\\file`.",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "- [ ] Confirm **EU** rollout in `apps/web/src/components/ChatView.tsx:42`",
      "    - Verify `docker.service` restart window",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "| Service | Action |",
      "| --- | --- |",
      "| billing | Rotate key |",
      "<!-- /t3:highlight -->",
    ].join("\n");

    // 1. Link with balanced parens + nested bold/italic + inline code containing markdown chars.
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "Check docs (v2) and Settings → Providers with **raw**, a*b*c, and C:\\dir\\file.",
        prefix: "other.ts L10 for context. ",
        suffix: " Confirm EU rollout",
        start: 60,
        end: 138,
      }),
    ]).toEqual([0]);

    // 2. Partial citation inside inline code with markdown chars.
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "**raw**, a*b*c",
        prefix: "Providers with ",
        suffix: ", and C:\\dir\\file.",
        start: 100,
        end: 114,
      }),
    ]).toEqual([0]);

    // 3. Multi-line list with GFM task checkbox + indented nested bullet + file-link chip shortening.
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "Confirm EU rollout in ChatView.tsx L42\nVerify docker.service restart window",
        prefix: "C:\\dir\\file. ",
        suffix: " Service Action",
        start: 140,
        end: 215,
      }),
    ]).toEqual([1]);

    // 4. Single-line citation of a file-chip-shortened bullet clears highlight 1 (and NOT plain prose).
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "Confirm EU rollout in ChatView.tsx L42",
        prefix: "",
        suffix: " Verify docker.service",
        start: 140,
        end: 178,
      }),
    ]).toEqual([1]);

    // 5. Citing a file-chip-shortened plain prose sentence must NOT clear any highlight.
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "Routine summary: see other.ts L10 for context.",
        prefix: "",
        suffix: " Check docs",
        start: 0,
        end: 46,
      }),
    ]).toEqual([]);

    // 6. Citing a rendered markdown table row clears highlight 2.
    expect([
      ...findCitedBotHighlightIndices(richMessage, {
        text: "billing\nRotate key",
        prefix: "Service Action ",
        suffix: "",
        start: 240,
        end: 258,
      }),
    ]).toEqual([2]);

    // 7. Full-highlight Reply citations built from markdown and truncated snippets always match their exact block.
    const reply0 = buildBotHighlightCitationFromMarkdown({
      threadRef,
      messageId,
      messageText: richMessage,
      highlightIndex: 0,
    });
    expect(reply0).not.toBeNull();
    expect([...findCitedBotHighlightIndices(richMessage, reply0!)]).toEqual([0]);

    const reply1 = buildBotHighlightCitationFromMarkdown({
      threadRef,
      messageId,
      messageText: richMessage,
      highlightIndex: 1,
    });
    expect(reply1).not.toBeNull();
    expect([...findCitedBotHighlightIndices(richMessage, reply1!)]).toEqual([1]);

    const replyFromTruncatedSnippet = buildBotHighlightCitationFromSnippet({
      threadRef,
      messageId,
      snippet: "Check docs (v2) and Settings → Providers…",
    });
    expect(replyFromTruncatedSnippet).not.toBeNull();
    expect([...findCitedBotHighlightIndices(richMessage, replyFromTruncatedSnippet!)]).toEqual([0]);

    // 8. Image-only highlight Reply citation clears that highlight.
    const imageMessage = "Status.\n\n<!-- t3:highlight -->\n![](chart.png)\n<!-- /t3:highlight -->";
    const imageReply = buildBotHighlightCitationFromMarkdown({
      threadRef,
      messageId,
      messageText: imageMessage,
      highlightIndex: 0,
    });
    expect(imageReply).not.toBeNull();
    expect([...findCitedBotHighlightIndices(imageMessage, imageReply!)]).toEqual([0]);
  });

  it("disambiguates similar file-chip highlights, supports column chips and adjacent partial cites, and preserves literal brackets/pipes", () => {
    // 1. Two similar file-chip highlights must resolve only the cited highlight, never both.
    const twinChips = [
      "<!-- t3:highlight -->",
      "Review `src/a.ts:42` now?",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Review `src/a.ts:42` later?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(twinChips, {
        text: "Review a.ts · L42 now?",
        prefix: "",
        suffix: " Review a.ts · L42 later?",
        start: 0,
        end: 22,
      }),
    ]).toEqual([0]);
    expect([
      ...findCitedBotHighlightIndices(twinChips, {
        text: "Review a.ts · L42 later?",
        prefix: "Review a.ts · L42 now? ",
        suffix: "",
        start: 23,
        end: 47,
      }),
    ]).toEqual([1]);

    // 2. Identical plain-prose file-chip citation must NOT clear a matching highlight.
    const plainAndHighlight = [
      "Review `src/a.ts:42` now?",
      "",
      "<!-- t3:highlight -->",
      "Review `src/a.ts:42` now?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(plainAndHighlight, {
        text: "Review a.ts · L42 now?",
        prefix: "",
        suffix: " Review a.ts · L42 now?",
        start: 0,
        end: 22,
      }),
    ]).toEqual([]);

    // 3. Partial citations beside file chips (word before chip or bare L42 token).
    const besideChip =
      "Intro.\n\n<!-- t3:highlight -->\nApprove `src/a.ts:42`\n<!-- /t3:highlight -->";
    expect([
      ...findCitedBotHighlightIndices(besideChip, {
        text: "Approve",
        prefix: "Intro. ",
        suffix: " a.ts · L42",
        start: 7,
        end: 14,
      }),
    ]).toEqual([0]);
    expect([
      ...findCitedBotHighlightIndices(besideChip, {
        text: "L42",
        prefix: "Approve a.ts · ",
        suffix: "",
        start: 22,
        end: 25,
      }),
    ]).toEqual([0]);

    // 4. File chip with column number (`L42:C3`).
    const columnChip =
      "<!-- t3:highlight -->\nCheck `src/a.ts:42:3` now please!\n<!-- /t3:highlight -->";
    expect([
      ...findCitedBotHighlightIndices(columnChip, {
        text: "Check a.ts · L42:C3 now please!",
        prefix: "",
        suffix: "",
        start: 0,
        end: 31,
      }),
    ]).toEqual([0]);

    // 5. Undefined literal bracketed labels and plain-prose pipes stay verbatim.
    const bracketsAndPipes = [
      "<!-- t3:highlight -->",
      "[prod][urgent] Confirm A | B or A || B",
      "<!-- /t3:highlight -->",
    ].join("\n");
    const parsed = parseBotHighlights(bracketsAndPipes);
    expect(parsed.highlights[0]?.snippet).toBe("[prod][urgent] Confirm A | B or A || B");
    expect([
      ...findCitedBotHighlightIndices(bracketsAndPipes, {
        text: "urgent",
        prefix: "[prod][",
        suffix: "] Confirm A | B",
        start: 7,
        end: 13,
      }),
    ]).toEqual([0]);
    expect([
      ...findCitedBotHighlightIndices(bracketsAndPipes, {
        text: "Confirm A | B or A || B",
        prefix: "[prod][urgent] ",
        suffix: "",
        start: 15,
        end: 38,
      }),
    ]).toEqual([0]);

    // 6. Markdown link carrying `:line` destination resolves its own block without clearing a sibling code chip.
    const linkAndCodeChips = [
      "<!-- t3:highlight -->",
      "Review [a.ts](/repo/src/a.ts:42) now?",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Review `src/a.ts:42` later?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(linkAndCodeChips, {
        text: "Review a.ts · L42 now?",
        prefix: "",
        suffix: " Review a.ts · L42 later?",
        start: 0,
        end: 22,
      }),
    ]).toEqual([0]);

    // 7. Plain-prose markdown link with `:line` does NOT clear a highlighted code chip.
    const plainLinkAndHighlightCode = [
      "Review [a.ts](/repo/src/a.ts:42) now?",
      "",
      "<!-- t3:highlight -->",
      "Review `src/a.ts:42` later?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(plainLinkAndHighlightCode, {
        text: "Review a.ts · L42 now?",
        prefix: "",
        suffix: " Review a.ts · L42 later?",
        start: 0,
        end: 22,
      }),
    ]).toEqual([]);

    // 8. Cross-block spanning citation covering a large chip highlight + small adjacent highlight clears BOTH.
    const asymmetricSpan = [
      "<!-- t3:highlight -->",
      "Please review the rollout plan in `src/deploy/plan.ts:42` before Friday afternoon today",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Approve key rotation",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(asymmetricSpan, {
        text: "Please review the rollout plan in plan.ts · L42 before Friday afternoon today\nApprove key rotation",
        prefix: "",
        suffix: "",
        start: 0,
        end: 98,
      }),
    ]).toEqual([0, 1]);

    const twoTokenSecondSpan = [
      "<!-- t3:highlight -->",
      "Check the release notes\n`src/a.ts:42`",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Deploy now?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(twoTokenSecondSpan, {
        text: "Check the release notes\na.ts · L42\nDeploy now?",
        prefix: "",
        suffix: "",
        start: 0,
        end: 46,
      }),
    ]).toEqual([0, 1]);

    // 9. Literal `L42` in plain prose must not block chip `L42` matching inside a highlight.
    const literalL42InPlain = [
      "The example is L42.",
      "",
      "<!-- t3:highlight -->",
      "Approve `src/a.ts:42`",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(literalL42InPlain, {
        text: "L42",
        prefix: "Approve a.ts · ",
        suffix: "",
        start: 35,
        end: 38,
      }),
    ]).toEqual([0]);

    // 10. Directional contiguous remainder matching never reuses tokens on non-adjacent similar highlights.
    const directionalSpan = [
      "<!-- t3:highlight -->",
      "Deploy staging?",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Check `src/a.ts:42` before release",
      "<!-- /t3:highlight -->",
      "",
      "<!-- t3:highlight -->",
      "Deploy to staging?",
      "<!-- /t3:highlight -->",
    ].join("\n");
    expect([
      ...findCitedBotHighlightIndices(directionalSpan, {
        text: "Check a.ts · L42 before release\nDeploy to staging?",
        prefix: "Deploy staging? ",
        suffix: "",
        start: 16,
        end: 66,
      }),
    ]).toEqual([1, 2]);
    expect([
      ...findCitedBotHighlightIndices(directionalSpan, {
        text: "Deploy staging?\nCheck a.ts · L42 before release",
        prefix: "",
        suffix: " Deploy to staging?",
        start: 0,
        end: 47,
      }),
    ]).toEqual([0, 1]);
  });
});
