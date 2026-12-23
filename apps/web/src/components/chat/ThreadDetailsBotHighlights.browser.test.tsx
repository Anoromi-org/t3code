import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotHighlight,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { setActiveBotHighlightId } from "./botHighlightStore";
import { ThreadDetailsBotHighlightsView } from "./ThreadDetailsBotHighlights";

const ENV_ID = EnvironmentId.make("env-highlights");
const THREAD_ID = ThreadId.make("thread-highlights");
const THREAD_KEY = scopedThreadKey(scopeThreadRef(ENV_ID, THREAD_ID));

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 20, 10, minute));

const makeHighlight = (id: string, minute: number): OrchestrationV2BotHighlight => ({
  id,
  messageId: MessageId.make(`msg-${minute}`),
  runId: RunId.make(`run-${minute}`),
  index: 0,
  snippet: `Decision ${id}`,
  createdAt: at(minute),
});

describe("ThreadDetailsBotHighlights", () => {
  it("hides cleanly when a thread is not a bot or has zero unresolved highlights", async () => {
    setActiveBotHighlightId(THREAD_KEY, null);
    {
      await using screen = await render(
        <ThreadDetailsBotHighlightsView
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          bot={undefined}
          canOperate
          onResolve={async () => true}
        />,
        { router: false },
      );
      expect(
        screen.container.querySelector('[data-testid="thread-details-bot-highlights"]'),
      ).toBeNull();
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
        <ThreadDetailsBotHighlightsView
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          bot={resolvedOnlyBot}
          canOperate
          onResolve={async () => true}
        />,
        { router: false },
      );
      expect(
        screen.container.querySelector('[data-testid="thread-details-bot-highlights"]'),
      ).toBeNull();
    }
  });

  it("steps up on repeated main clicks, steps backwards via down button and Shift+Click, and clears via context menu", async () => {
    setActiveBotHighlightId(THREAD_KEY, null);
    const hOld = makeHighlight("msg-1#0", 1);
    const hMid = makeHighlight("msg-2#0", 2);
    const hNew = makeHighlight("msg-3#0", 3);
    const bot: OrchestrationV2ThreadBotConfig = {
      instructions: "Watch PRs",
      subscription: { kind: "all_projects" },
      watchedThreadIds: [],
      ignoredThreadIds: [],
      highlights: [hOld, hMid, hNew],
    };

    const stepped: string[] = [];
    const resolvedCalls: Array<{ readonly highlightId?: string; readonly all?: true }> = [];
    let returnedToBottom = 0;

    await using screen = await render(
      <ThreadDetailsBotHighlightsView
        environmentId={ENV_ID}
        threadId={THREAD_ID}
        bot={bot}
        canOperate
        onResolve={async (input) => {
          resolvedCalls.push(input);
          return true;
        }}
        onStepToHighlight={(highlight) => stepped.push(highlight.id)}
        onReturnToBottom={() => {
          returnedToBottom += 1;
        }}
      />,
      { router: false },
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="thread-details-bot-highlights-trigger"]',
    )!;
    const count = screen.container.querySelector<HTMLElement>(
      '[data-testid="thread-details-bot-highlights-count"]',
    )!;
    const upButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="thread-details-bot-highlights-up"]',
    )!;
    const downButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="thread-details-bot-highlights-down"]',
    )!;

    // Initial state shows raw count `3`.
    expect(count.textContent).toBe("3");

    // Repeated clicks on the main Highlights row step UP: 1/3 (newest) -> 2/3 -> 3/3 (oldest) -> wraps to 1/3.
    await userEvent.click(trigger);
    expect(stepped).toEqual(["msg-3#0"]);
    expect(count.textContent).toBe("1 / 3");

    await userEvent.click(trigger);
    expect(stepped).toEqual(["msg-3#0", "msg-2#0"]);
    expect(count.textContent).toBe("2 / 3");

    await userEvent.click(upButton);
    expect(stepped).toEqual(["msg-3#0", "msg-2#0", "msg-1#0"]);
    expect(count.textContent).toBe("3 / 3");

    await userEvent.click(trigger);
    expect(stepped).toEqual(["msg-3#0", "msg-2#0", "msg-1#0", "msg-3#0"]);
    expect(count.textContent).toBe("1 / 3");

    // Step up to 2/3, then step backwards via ↓ to 1/3, then past newest returns to bottom.
    await userEvent.click(trigger);
    expect(count.textContent).toBe("2 / 3");

    await userEvent.click(downButton);
    expect(stepped.at(-1)).toBe("msg-3#0");
    expect(count.textContent).toBe("1 / 3");

    await userEvent.click(downButton);
    expect(returnedToBottom).toBe(1);
    expect(count.textContent).toBe("3");

    // Shift+Click on main row also steps backwards from 2/3 -> 1/3.
    await userEvent.click(trigger); // 1/3
    await userEvent.click(trigger); // 2/3
    expect(count.textContent).toBe("2 / 3");
    trigger.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    await vi.waitFor(() => {
      expect(count.textContent).toBe("1 / 3");
    });

    // Right-click context menu offers Clear current highlight and Clear all highlights.
    const section = screen.container.querySelector<HTMLElement>(
      '[data-testid="thread-details-bot-highlights"]',
    )!;
    section.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
    );
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Clear current highlight");
      expect(document.body.textContent).toContain("Clear all highlights");
    });

    const clearCurrent = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Clear current highlight"))!;
    await userEvent.click(clearCurrent);
    await vi.waitFor(() => {
      expect(resolvedCalls).toEqual([{ highlightId: "msg-3#0" }]);
      expect(count.textContent).toBe("3");
    });

    // Open context menu again when unstepped -> Clear all highlights resolves everything.
    section.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
    );
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Clear all highlights");
    });
    const clearAll = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes("Clear all highlights"),
    )!;
    await userEvent.click(clearAll);
    await vi.waitFor(() => {
      expect(resolvedCalls).toEqual([{ highlightId: "msg-3#0" }, { all: true }]);
    });
  });

  it("renders highlighted blocks with a 2px left margin border without shifting unhighlighted prose", async () => {
    await using screen = await render(
      <div className="p-8">
        <div className="bot-highlight-plain-segment">
          <p data-testid="plain-prose">Unhighlighted status update.</p>
        </div>
        <div
          data-bot-highlight-id="msg-1#0"
          data-bot-highlight-active="true"
          className="bot-highlight-block"
        >
          <p data-testid="highlighted-prose">Needs your decision on PR #42.</p>
        </div>
      </div>,
      { router: false },
    );

    const plain = screen.container.querySelector<HTMLElement>('[data-testid="plain-prose"]')!;
    const highlighted = screen.container.querySelector<HTMLElement>(
      '[data-testid="highlighted-prose"]',
    )!;
    const block = screen.container.querySelector<HTMLElement>('[data-bot-highlight-id="msg-1#0"]')!;

    const style = getComputedStyle(block);
    expect(style.borderInlineStartWidth).toBe("2px");
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");

    // Prose x-alignment must match pixel-for-pixel.
    const plainLeft = plain.getBoundingClientRect().left;
    const highlightedLeft = highlighted.getBoundingClientRect().left;
    expect(Math.abs(plainLeft - highlightedLeft)).toBeLessThan(0.5);
  });
});
