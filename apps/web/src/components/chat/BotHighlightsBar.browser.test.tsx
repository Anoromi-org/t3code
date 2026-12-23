import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotHighlight,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { setActiveBotHighlightId } from "./botHighlightStore";
import { BotHighlightsBarView } from "./BotHighlightsBar";
import { captureBotHighlightCitationFromDom } from "./BotHighlightsBar.logic";
import { AssistantTimelineRow } from "./TimelineAssistantRows";
import {
  TimelineRowCtx,
  type TimelineRow,
  type TimelineRowSharedState,
} from "./timelineRowContext";
import { TooltipProvider } from "../ui/tooltip";

const ENV_ID = EnvironmentId.make("env-highlights");
const THREAD_ID = ThreadId.make("thread-highlights");
const THREAD_REF = scopeThreadRef(ENV_ID, THREAD_ID);
const THREAD_KEY = scopedThreadKey(THREAD_REF);

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 20, 10, minute));

const makeHighlight = (
  id: string,
  minute: number,
  snippet?: string,
): OrchestrationV2BotHighlight => ({
  id,
  messageId: MessageId.make(`msg-${minute}`),
  runId: RunId.make(`run-${minute}`),
  index: 0,
  snippet: snippet ?? `Decision ${id}`,
  createdAt: at(minute),
});

describe("BotHighlightsBar", () => {
  it("hides cleanly when a thread is not a bot or has zero unresolved highlights", async () => {
    setActiveBotHighlightId(THREAD_KEY, null);
    {
      await using screen = await render(
        <BotHighlightsBarView
          threadRef={THREAD_REF}
          bot={undefined}
          canOperate
          onResolve={async () => true}
          onReplyToHighlight={() => true}
        />,
        { router: false },
      );
      expect(screen.container.querySelector('[data-testid="bot-highlights-bar"]')).toBeNull();
    }

    const resolvedOnlyBot: OrchestrationV2ThreadBotConfig = {
      instructions: "Watch PRs",
      subscription: { kind: "none" },
      watchedThreadIds: [],
      ignoredThreadIds: [],
      highlights: [{ ...makeHighlight("done#0", 1), resolvedAt: at(2) }],
    };
    {
      await using screen = await render(
        <BotHighlightsBarView
          threadRef={THREAD_REF}
          bot={resolvedOnlyBot}
          canOperate
          onResolve={async () => true}
          onReplyToHighlight={() => true}
        />,
        { router: false },
      );
      expect(screen.container.querySelector('[data-testid="bot-highlights-bar"]')).toBeNull();
    }
  });

  it("renders actions in exact [↑ | ↓ | ✓ | ↩ Reply] order, steps, auto-advances on dismiss, and cites without clearing on Reply", async () => {
    setActiveBotHighlightId(THREAD_KEY, null);
    const hOld = makeHighlight("msg-1#h0", 1, "Oldest highlight snippet");
    const hMid = makeHighlight("msg-2#h0", 2, "Middle highlight snippet");
    const hNew = makeHighlight("msg-3#h0", 3, "Newest highlight snippet");

    const stepped: string[] = [];
    const replied: string[] = [];
    const resolvedCalls: Array<{ readonly highlightId?: string; readonly all?: true }> = [];
    let returnedToBottom = 0;

    function Harness() {
      const [highlights, setHighlights] = useState<ReadonlyArray<OrchestrationV2BotHighlight>>([
        hOld,
        hMid,
        hNew,
      ]);
      const bot: OrchestrationV2ThreadBotConfig = {
        instructions: "Watch PRs",
        subscription: { kind: "all_projects" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
        highlights,
      };
      return (
        <BotHighlightsBarView
          threadRef={THREAD_REF}
          bot={bot}
          canOperate
          onResolve={async (input) => {
            resolvedCalls.push(input);
            if (input.all === true) {
              setHighlights((current) => current.map((item) => ({ ...item, resolvedAt: at(9) })));
            } else if (input.highlightId !== undefined) {
              setHighlights((current) =>
                current.map((item) =>
                  item.id === input.highlightId ? { ...item, resolvedAt: at(9) } : item,
                ),
              );
            }
            return true;
          }}
          onReplyToHighlight={(highlight) => {
            replied.push(highlight.id);
            return true;
          }}
          onStepToHighlight={(highlight) => stepped.push(highlight.id)}
          onReturnToBottom={() => {
            returnedToBottom += 1;
          }}
        />
      );
    }

    await using screen = await render(<Harness />, { router: false });

    const actionsCluster = screen.container.querySelector<HTMLElement>(
      '[data-testid="bot-highlights-bar-actions"]',
    )!;
    const actionTestIds = Array.from(
      actionsCluster.querySelectorAll<HTMLElement>("[data-testid]"),
    ).map((el) => el.dataset.testid);
    expect(actionTestIds).toEqual([
      "bot-highlights-bar-up",
      "bot-highlights-bar-down",
      "bot-highlights-bar-dismiss",
      "bot-highlights-bar-reply",
    ]);

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="bot-highlights-bar-trigger"]',
    )!;
    const count = screen.container.querySelector<HTMLElement>(
      '[data-testid="bot-highlights-bar-count"]',
    )!;
    const snippet = screen.container.querySelector<HTMLElement>(
      '[data-testid="bot-highlights-bar-snippet"]',
    )!;
    const upButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="bot-highlights-bar-up"]',
    )!;
    const downButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="bot-highlights-bar-down"]',
    )!;
    const dismissButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="bot-highlights-bar-dismiss"]',
    )!;
    const replyButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="bot-highlights-bar-reply"]',
    )!;

    // Initial unstepped state shows count `3` and latest snippet.
    expect(count.textContent).toBe("3");
    expect(snippet.textContent).toBe("Newest highlight snippet");

    // Clicking Reply when unstepped cites the latest highlight WITHOUT clearing it.
    await userEvent.click(replyButton);
    expect(replied).toEqual(["msg-3#h0"]);
    expect(resolvedCalls).toEqual([]);
    expect(count.textContent).toBe("3");

    // Stepping up moves 1/3 (newest) -> 2/3 (middle) -> 3/3 (oldest) -> wraps to 1/3.
    await userEvent.click(trigger);
    expect(stepped).toEqual(["msg-3#h0"]);
    expect(count.textContent).toBe("1 / 3");
    expect(snippet.textContent).toBe("Newest highlight snippet");

    await userEvent.click(upButton);
    expect(stepped).toEqual(["msg-3#h0", "msg-2#h0"]);
    expect(count.textContent).toBe("2 / 3");
    expect(snippet.textContent).toBe("Middle highlight snippet");

    // Clicking Reply while stepped cites the active highlight WITHOUT clearing it.
    await userEvent.click(replyButton);
    expect(replied).toEqual(["msg-3#h0", "msg-2#h0"]);
    expect(resolvedCalls).toEqual([]);

    // Down steps newer to 1/3, then past newest returns to bottom.
    await userEvent.click(downButton);
    expect(count.textContent).toBe("1 / 3");
    await userEvent.click(downButton);
    expect(returnedToBottom).toBe(1);
    expect(count.textContent).toBe("3");

    // Dismissing active highlight (2/3 middle) resolves it and auto-advances to the next open highlight (oldest).
    await userEvent.click(trigger); // 1/3 newest
    await userEvent.click(trigger); // 2/3 middle
    await userEvent.click(dismissButton);
    await vi.waitFor(() => {
      expect(resolvedCalls).toEqual([{ highlightId: "msg-2#h0" }]);
      expect(count.textContent).toBe("2 / 2");
      expect(snippet.textContent).toBe("Oldest highlight snippet");
      expect(stepped.at(-1)).toBe("msg-1#h0");
    });

    // Shift+Click on ✓ clears all remaining highlights and hides the bar.
    dismissButton.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    await vi.waitFor(() => {
      expect(resolvedCalls).toEqual([{ highlightId: "msg-2#h0" }, { all: true }]);
      expect(screen.container.querySelector('[data-testid="bot-highlights-bar"]')).toBeNull();
    });
  });

  it("renders hover micro-actions in [✓ | ↩] order without polluting text extraction or prose alignment", async () => {
    setActiveBotHighlightId(THREAD_KEY, null);
    const dismissed: string[] = [];
    const replied: Array<{ readonly highlightId: string; readonly citationText: string | null }> =
      [];
    const messageId = MessageId.make("msg-hover");
    const highlightId = `${messageId}#h0`;
    const row: Extract<TimelineRow, { kind: "message" }> = {
      kind: "message",
      id: messageId,
      createdAt: "2026-12-20T10:05:00.000Z",
      message: {
        id: messageId,
        role: "assistant",
        runId: RunId.make("run-hover"),
        text: [
          "Unhighlighted status update.",
          "",
          "<!-- t3:highlight -->",
          "Needs your decision on **PR #42** with `DB_ID`.",
          "<!-- /t3:highlight -->",
        ].join("\n"),
        createdAt: "2026-12-20T10:05:00.000Z",
        updatedAt: "2026-12-20T10:05:00.000Z",
        streaming: false,
      },
      showAssistantMeta: false,
      assistantMetaBelow: false,
      showAssistantCopyButton: false,
      assistantCopyStreaming: false,
    };

    const sharedState = {
      pendingApprovals: new Map(),
      respondingRequestIds: [],
      canOperateThread: true,
      onRespondToApproval: undefined,
      citationRequest: null,
      onReplyToResponse: undefined,
      openBotHighlightIds: new Set([highlightId]),
      onDismissBotHighlight: async (id: string) => {
        dismissed.push(id);
        return true;
      },
      onReplyToBotHighlight: (target) => {
        const viewport =
          target.blockElement?.closest<HTMLElement>("[data-assistant-citation-viewport]") ?? null;
        const citation =
          viewport && target.blockElement
            ? captureBotHighlightCitationFromDom({
                viewport,
                highlightElement: target.blockElement,
                threadRef: THREAD_REF,
              })
            : null;
        replied.push({ highlightId: target.highlightId, citationText: citation?.text ?? null });
        return true;
      },
      listRef: { current: null },
      timestampFormat: "24-hour",
      routeThreadKey: THREAD_KEY,
      threadRef: THREAD_REF,
      markdownCwd: undefined,
      resolvedTheme: "light",
      workspaceRoot: undefined,
      skills: [],
      runs: [],
      activeThreadEnvironmentId: ENV_ID,
      onRevertToTurnCount: () => {},
      onUseArtifactTemplate: () => {},
      onSendAppMessage: undefined,
      onAppFullscreenChange: () => {},
      onRunShellCommand: undefined,
      findActive: false,
      onImageExpand: () => {},
      onOpenToolDiff: undefined,
      renderHtmlRender: undefined,
      turnItemSource: undefined,
      onOpenThread: () => {},
      workflowOpening: null,
      onForkFromRun: undefined,
      onToggleTurnFold: () => {},
      onToggleAttemptFold: () => {},
      onFileOpen: () => {},
      onFileDownload: () => {},
      openPullRequest: () => {},
      onToggleWorkGroup: () => {},
      onToggleWorkEntry: () => {},
      onCancelWorktreeSetup: null,
      retryableWorkspacePreparationRunIds: new Set(),
      onRetryWorkspacePreparation: null,
      onWorktreeSetupWorkLocally: null,
      onOpenWorktreeSetupTerminal: null,
      workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
      onCiteAssistantText: undefined,
      onAskAssistantTextInSideChat: undefined,
      readAloudEnabled: false,
    } satisfies TimelineRowSharedState;

    await using screen = await render(
      <TooltipProvider>
        <TimelineRowCtx value={sharedState}>
          <div data-assistant-citation-viewport="true" className="p-8">
            <AssistantTimelineRow row={row} />
          </div>
        </TimelineRowCtx>
      </TooltipProvider>,
    );

    const plainP = screen.container.querySelector<HTMLElement>(".bot-highlight-plain-segment p")!;
    const block = screen.container.querySelector<HTMLElement>(
      `[data-bot-highlight-id="${CSS.escape(highlightId)}"]`,
    )!;
    const highlightedP = block.querySelector<HTMLElement>("p")!;
    const actions = block.querySelector<HTMLElement>('[data-bot-highlight-actions="true"]')!;

    // Calm rest state: 2px left border inside container bounds (never clipped by LegendList contain:content), transparent background, hidden micro-actions.
    const blockStyle = getComputedStyle(block);
    expect(blockStyle.borderInlineStartWidth).toBe("2px");
    expect(blockStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(block.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      plainP.getBoundingClientRect().left - 0.5,
    );
    expect(highlightedP.getBoundingClientRect().left).toBeGreaterThan(
      block.getBoundingClientRect().left,
    );
    expect(getComputedStyle(actions).opacity).toBe("0");
    expect(actions.hasAttribute("data-thread-find-ignore")).toBe(true);
    expect(actions.classList.contains("select-none")).toBe(true);

    // Exact [ ✓ | ↩ ] order inside hover actions.
    const microButtonIds = Array.from(actions.querySelectorAll<HTMLElement>("[data-testid]")).map(
      (el) => el.dataset.testid,
    );
    expect(microButtonIds).toEqual([
      `bot-highlight-dismiss-${highlightId}`,
      `bot-highlight-reply-${highlightId}`,
    ]);

    // Stepping to the highlight reveals the micro-actions and adds subtle active background.
    setActiveBotHighlightId(THREAD_KEY, highlightId);
    await vi.waitFor(() => {
      expect(block.dataset.botHighlightStepped).toBe("true");
      expect(getComputedStyle(actions).opacity).toBe("1");
    });

    // Clicking ↩ captures clean DOM text (no button chrome!) and does NOT dismiss.
    const replyBtn = actions.querySelector<HTMLButtonElement>(
      `[data-testid="bot-highlight-reply-${highlightId}"]`,
    )!;
    await userEvent.click(replyBtn);
    expect(replied).toEqual([
      {
        highlightId,
        citationText: "Needs your decision on PR #42 with DB_ID.",
      },
    ]);
    expect(dismissed).toEqual([]);

    // Clicking ✓ dismisses that specific highlight immediately.
    const dismissBtn = actions.querySelector<HTMLButtonElement>(
      `[data-testid="bot-highlight-dismiss-${highlightId}"]`,
    )!;
    await userEvent.click(dismissBtn);
    expect(dismissed).toEqual([highlightId]);
  });
});
