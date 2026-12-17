import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotTriageItem,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef, useState } from "react";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../test/render";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "../hooks/useSettings";
import type { AssistantCitationSourceAnchor } from "../lib/assistantTextSelection";
import { BotTriageUpNext } from "../components/chat/BotTriageQueue";
import { useFocusComposerOnThreadOpen } from "../components/chat/useFocusComposerOnThreadOpen";
import { VimModeHost } from "./VimModeHost";
import {
  notifyVimTriageItemOpened,
  registerChatVimBridge,
  registerSidebarVimBridge,
  registerTimelineVimBridge,
} from "./vimActionsBridge";
import { getVimRuntimeStore, resetVimRuntimeState } from "./vimEngine";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("env-vim"),
  threadId: ThreadId.make("thread-vim"),
};

function VimHarness({
  onCite,
  onOpenThread,
  onCopyCode,
  onClickLink,
}: {
  readonly onCite: (citation: AssistantCitation, anchor: AssistantCitationSourceAnchor) => boolean;
  readonly onOpenThread: (threadId: string) => void;
  readonly onCopyCode?: () => void;
  readonly onClickLink?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [foldExpanded, setFoldExpanded] = useState(false);
  const [activeThread, setActiveThread] = useState("thread-1");
  const activeThreadRef = {
    environmentId: TEST_THREAD_REF.environmentId,
    threadId: ThreadId.make(activeThread),
  };

  useFocusComposerOnThreadOpen(activeThreadRef, rootElement, true, false, () => {
    composerRef.current?.focus();
  });

  useEffect(() => {
    setRootElement(rootRef.current);
  }, []);

  useEffect(() => {
    const unregisterChat = registerChatVimBridge({
      focusComposer: () => composerRef.current?.focus(),
      openDetails: () => {},
      openThreadFind: () => false,
      isThreadFindOpen: () => false,
      closeThreadFind: () => {},
      citeAssistantText: onCite,
    });
    const unregisterTimeline = registerTimelineVimBridge({
      getViewport: () => viewportRef.current,
      getThreadRef: () => TEST_THREAD_REF,
      getThreadKey: () => activeThread,
      getListRef: () => null,
      getRows: () => [],
      collapseAllFolds: () => setFoldExpanded(false),
      expandAllFolds: () => setFoldExpanded(true),
    });
    const unregisterSidebar = registerSidebarVimBridge({
      ensureOpen: () => {},
    });
    return () => {
      unregisterChat();
      unregisterTimeline();
      unregisterSidebar();
    };
  }, [activeThread, onCite]);

  return (
    <div ref={rootRef} className="flex h-dvh w-full">
      <aside data-app-sidebar="" data-workspace-area="sidebar" tabIndex={-1} className="w-60 p-2">
        <input type="search" aria-label="Search threads" />
        <ul>
          <li data-thread-item="thread-1">
            <div
              role="button"
              tabIndex={0}
              data-sidebar-row="thread-1"
              aria-current={activeThread === "thread-1" ? "page" : undefined}
              onClick={() => {
                setActiveThread("thread-1");
                onOpenThread("thread-1");
              }}
            >
              First thread
            </div>
          </li>
          <li data-thread-item="thread-2">
            <div
              role="button"
              tabIndex={0}
              data-sidebar-row="thread-2"
              aria-current={activeThread === "thread-2" ? "page" : undefined}
              onClick={() => {
                setActiveThread("thread-2");
                onOpenThread("thread-2");
              }}
            >
              Second thread
            </div>
          </li>
        </ul>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div data-workspace-area="conversation" className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={viewportRef}
            data-assistant-citation-viewport="true"
            className="relative h-full overflow-auto p-4"
          >
            <div
              className="messages-timeline-scroll h-full overflow-y-auto"
              tabIndex={-1}
              data-workspace-focus-default=""
            >
              <div data-timeline-row-id="row-fold" data-timeline-row-kind="work-toggle">
                <button
                  type="button"
                  aria-expanded={foldExpanded}
                  onClick={() => setFoldExpanded((current) => !current)}
                >
                  Ran 2 tools
                </button>
              </div>
              <div
                data-timeline-row-id="row-msg-1"
                data-timeline-row-kind="message"
                data-message-id="msg-1"
                data-message-role="assistant"
              >
                <div
                  data-assistant-citation-source={MessageId.make("msg-1")}
                  data-assistant-citation-environment={TEST_THREAD_REF.environmentId}
                  data-assistant-citation-thread={TEST_THREAD_REF.threadId}
                >
                  <p>
                    First assistant paragraph for Vim navigation with{" "}
                    <a
                      href="#docs"
                      onClick={(event) => {
                        event.preventDefault();
                        onClickLink?.();
                      }}
                    >
                      inline link
                    </a>
                    .
                  </p>
                  <p>Second assistant paragraph to cite in Visual Line mode.</p>
                  <div className="chat-markdown-codeblock" data-language="ts">
                    <div className="chat-markdown-codeblock-header">
                      <span>ts</span>
                      <button type="button" onClick={() => onCopyCode?.()}>
                        Copy
                      </button>
                    </div>
                    <pre>
                      <code>const answer = 42;</code>
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div data-workspace-area="composer" className="border-t p-3">
          <div
            ref={composerRef}
            data-testid="composer-editor"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="Prompt composer"
            className="min-h-8 border p-2"
          />
        </div>
      </main>
      <VimModeHost />
    </div>
  );
}

describe("Vim Mode browser workflow", () => {
  it("supports Normal navigation, V + t + c visual citing into composer, Escape back to Normal, fold toggling, and sidebar g s + t + Enter", async () => {
    resetVimRuntimeState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, vimKeyset: "andrii-vim" });

    const cited: Array<{ citation: AssistantCitation; anchor: AssistantCitationSourceAnchor }> = [];
    const openedThreads: string[] = [];

    await using screen = await render(
      <VimHarness
        onCite={(citation, anchor) => {
          cited.push({ citation, anchor });
          return true;
        }}
        onOpenThread={(id) => openedThreads.push(id)}
      />,
      // Isolated Vim harness does not mount TanStack Router routes.
      { router: false },
    );

    expect(screen.container.querySelector("[data-vim-status-strip]")).toBeNull();
    // Initial thread mount focuses composer (Insert); Escape enters Normal mode on timeline.
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
    });

    // Jump to top (g g) -> lands on the fold row, toggle it with z a.
    await userEvent.keyboard("gg");
    await vi.waitFor(() => {
      const cursor = screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]');
      expect(cursor?.textContent).toContain("Ran 2 tools");
    });

    await userEvent.keyboard("za");
    await vi.waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Ran 2 tools" }).element().getAttribute("aria-expanded"),
      ).toBe("true");
    });

    // Move down to first paragraph (`t`), enter Visual-Line (`V`), extend to second paragraph (`t`), cite (`c`).
    await userEvent.keyboard("t");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("First assistant paragraph");
    });

    await userEvent.keyboard("Vt");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("visual-line");
      expect(screen.container.querySelectorAll('[data-vim-selected="true"]').length).toBe(2);
    });

    await userEvent.keyboard("c");
    await vi.waitFor(() => {
      expect(cited).toHaveLength(1);
      expect(getVimRuntimeStore().get().mode).toBe("insert");
      expect(getVimRuntimeStore().get().pane).toBe("composer");
    });
    expect(cited[0]!.citation.messageId).toBe(MessageId.make("msg-1"));
    expect(cited[0]!.citation.text).toContain("First assistant paragraph");
    expect(cited[0]!.citation.text).toContain("Second assistant paragraph");
    expect(document.activeElement?.getAttribute("data-testid")).toBe("composer-editor");

    // Press Escape in focused composer -> blurs cleanly back to Normal mode on timeline.
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
    });
    expect(document.activeElement?.getAttribute("data-testid")).not.toBe("composer-editor");

    // Switch to sidebar (`g s`), move down (`t`), press Enter -> opens Second thread and returns to timeline.
    await userEvent.keyboard("gs");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().pane).toBe("sidebar");
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-sidebar-cursor="true"]')?.dataset
          .sidebarRow,
      ).toBe("thread-1");
    });

    await userEvent.keyboard("t");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-sidebar-cursor="true"]')?.dataset
          .sidebarRow,
      ).toBe("thread-2");
    });

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(openedThreads).toEqual(["thread-2"]);
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(document.activeElement?.getAttribute("data-testid")).not.toBe("composer-editor");
    });

    // Pressing `?` immediately after sidebar thread switch opens the cheatsheet (not composer text).
    await userEvent.keyboard("?");
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    });
    expect(screen.container.querySelector('[data-testid="composer-editor"]')?.textContent).toBe("");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    // Character Visual citing (`v` + `w` + `c`) cites a sub-block word range cleanly.
    await userEvent.keyboard("ggtvwc");
    await vi.waitFor(() => {
      expect(cited).toHaveLength(2);
      expect(getVimRuntimeStore().get().mode).toBe("insert");
    });
    expect(cited[1]!.citation.text).toBe("First a");

    // Non-editable focus change from sidebar back to timeline synchronizes active pane.
    await userEvent.keyboard("{Escape}gs");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().pane).toBe("sidebar");
    });
    screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")?.focus();
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
      expect(screen.container.querySelector('[data-vim-cursor="true"]')).not.toBeNull();
    });

    // Disabling Vim mode clears all painted DOM highlights cleanly.
    await persistClientSettingsPatch({ vimKeyset: "off" }, async () => {});
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-vim-status-strip]")).toBeNull();
      expect(screen.container.querySelector('[data-vim-cursor="true"]')).toBeNull();
      expect(screen.container.querySelector('[data-vim-sidebar-cursor="true"]')).toBeNull();
    });
  });

  it("moves the Vim cursor on timeline clicks without hijacking interactive elements or drag selection", async () => {
    resetVimRuntimeState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, vimKeyset: "andrii-vim" });

    const onCopyCode = vi.fn();
    const onClickLink = vi.fn();

    await using screen = await render(
      <VimHarness
        onCite={() => true}
        onOpenThread={() => {}}
        onCopyCode={onCopyCode}
        onClickLink={onClickLink}
      />,
      { router: false },
    );

    expect(screen.container.querySelector("[data-vim-status-strip]")).toBeNull();
    const paragraphs = Array.from(screen.container.querySelectorAll<HTMLParagraphElement>("p"));
    const firstParagraph = paragraphs[0]!;
    const secondParagraph = paragraphs[1]!;

    // While in Insert mode (composer focused), clicking a timeline paragraph switches to Normal
    // mode on that exact block and lets `t`/`n` continue immediately from it.
    const composer = screen.container.querySelector<HTMLElement>('[data-testid="composer-editor"]');
    composer?.focus();
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("insert");
    });

    await userEvent.click(firstParagraph);
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
      expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
        firstParagraph,
      );
      expect(screen.container.querySelector('[data-vim-gutter-rail="true"]')).not.toBeNull();
    });

    // Pressing `t` (down in andrii-vim) moves directly to the second paragraph.
    await userEvent.keyboard("t");
    await vi.waitFor(() => {
      expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
        secondParagraph,
      );
    });

    // Clicking back on the first paragraph moves the cursor back without needing keyboard motions.
    await userEvent.click(firstParagraph);
    await vi.waitFor(() => {
      expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
        firstParagraph,
      );
    });

    // Clicking the code block body selects the code block, while clicking Copy runs the button normally.
    const codeElement = screen.container.querySelector<HTMLElement>("pre code")!;
    const codeWrapper = screen.container.querySelector<HTMLElement>(".chat-markdown-codeblock")!;
    await userEvent.click(codeElement);
    await vi.waitFor(() => {
      expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
        codeWrapper,
      );
    });

    // Move cursor to second paragraph, then click Copy button and inline link: neither hijacks cursor.
    await userEvent.click(secondParagraph);
    await vi.waitFor(() => {
      expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
        secondParagraph,
      );
    });

    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(onCopyCode).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
      secondParagraph,
    );

    await userEvent.click(screen.getByRole("link", { name: "inline link" }));
    expect(onClickLink).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
      secondParagraph,
    );

    // Non-collapsed text selection (simulating drag highlight) does not move the Vim cursor.
    const textNode = firstParagraph.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    firstParagraph.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(selection?.toString()).toBe("First");
    expect(screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')).toBe(
      secondParagraph,
    );
    selection?.removeAllRanges();
  });

  it("renders nothing and intercepts nothing when vimKeyset is off", async () => {
    resetVimRuntimeState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, vimKeyset: "off" });

    const onCite = vi.fn(() => true);
    await using screen = await render(
      <VimHarness onCite={onCite} onOpenThread={() => {}} />,
      // Isolated Vim harness does not mount TanStack Router routes.
      { router: false },
    );

    expect(screen.container.querySelector("[data-vim-status-strip]")).toBeNull();
    await userEvent.keyboard("ggtc");
    expect(onCite).not.toHaveBeenCalled();
  });

  it("navigates Bot Triage Up-Next Peek with g p, j/k, Enter, Escape, g n, and lands cursor on revealed sections", async () => {
    resetVimRuntimeState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, vimKeyset: "andrii-vim" });

    const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 16, 9, minute));
    const initialItems: ReadonlyArray<OrchestrationV2BotTriageItem> = [
      {
        id: "triage-1",
        messageId: MessageId.make("msg-triage"),
        sectionIndex: 0,
        priority: "high",
        title: "Urgent PR review needed",
        excerpt: "Please review the rebase diff.",
        status: "waiting",
        createdAt: at(1),
        updatedAt: at(1),
      },
      {
        id: "triage-2",
        messageId: MessageId.make("msg-triage"),
        sectionIndex: 1,
        priority: "medium",
        title: "Nightly benchmark summary",
        excerpt: "Latency stayed flat.",
        status: "waiting",
        createdAt: at(2),
        updatedAt: at(2),
      },
    ];
    const openedIds: string[] = [];

    function BotTriageVimHarness() {
      const viewportRef = useRef<HTMLDivElement>(null);
      const [items, setItems] = useState(initialItems);

      const handleOpenItem = (item: OrchestrationV2BotTriageItem) => {
        openedIds.push(item.id);
        setItems((current) =>
          current.map((candidate) =>
            candidate.id === item.id ? { ...candidate, status: "shown" as const } : candidate,
          ),
        );
        queueMicrotask(() => notifyVimTriageItemOpened("row-triage", item.id));
      };

      const bot: OrchestrationV2ThreadBotConfig = {
        instructions: "Watch PRs",
        subscription: { kind: "all_projects" },
        watchedThreadIds: [],
        ignoredThreadIds: [],
        triageQueueEnabled: true,
        triageItems: items,
      };

      useEffect(() => {
        const unregisterTimeline = registerTimelineVimBridge({
          getViewport: () => viewportRef.current,
          getThreadRef: () => TEST_THREAD_REF,
          getThreadKey: () => "bot-thread",
          getListRef: () => null,
          getRows: () => [],
          collapseAllFolds: () => {},
          expandAllFolds: () => {},
        });
        return () => {
          unregisterTimeline();
        };
      }, []);

      const shownItems = items.filter((item) => item.status === "shown");

      return (
        <div className="flex h-dvh w-full flex-col">
          <div data-workspace-area="conversation" className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={viewportRef}
              data-assistant-citation-viewport="true"
              className="relative h-full overflow-auto p-4"
            >
              <div
                className="messages-timeline-scroll h-full overflow-y-auto"
                tabIndex={-1}
                data-workspace-focus-default=""
              >
                <div
                  data-timeline-row-id="row-existing"
                  data-timeline-row-kind="message"
                  data-message-id="msg-existing"
                  data-message-role="assistant"
                >
                  <p>Existing timeline summary.</p>
                </div>
                {shownItems.length > 0 ? (
                  <div
                    data-timeline-row-id="row-triage"
                    data-timeline-row-kind="message"
                    data-message-id="msg-triage"
                    data-message-role="assistant"
                  >
                    {shownItems.map((item) => (
                      <section key={item.id} data-triage-item-id={item.id}>
                        <p>{item.title}</p>
                      </section>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div data-workspace-area="composer" className="relative border-t p-3">
            <BotTriageUpNext
              threadRef={TEST_THREAD_REF}
              bot={bot}
              canOperate
              onOpenItem={handleOpenItem}
            />
          </div>
          <VimModeHost />
        </div>
      );
    }

    await using screen = await render(<BotTriageVimHarness />, { router: false });
    expect(screen.container.querySelector("[data-vim-status-strip]")).toBeNull();
    expect(getVimRuntimeStore().get().mode).toBe("normal");
    expect(getVimRuntimeStore().get().pane).toBe("timeline");

    // Wait for initial cursor on the last timeline block, then step further down (`t`) into Up-Next cards.
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Existing timeline summary.");
    });

    await userEvent.keyboard("t");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-testid="bot-triage-waiting-list"]'),
      ).not.toBeNull();
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Urgent PR review needed");
      expect(screen.container.querySelector('[data-vim-cursor="true"]')).toBeNull();
    });

    // Stepping down (`t` / `j`) moves to the second card; stepping back up (`n` / `k`) returns to card 0.
    await userEvent.keyboard("t");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Nightly benchmark summary");
    });

    await userEvent.keyboard("n");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Urgent PR review needed");
    });

    // Pressing up (`n` / `k`) while on the first waiting card closes Peek and lands back on the last timeline block.
    await userEvent.keyboard("n");
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-testid="bot-triage-waiting-list"]')).toBeNull();
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Existing timeline summary.");
    });

    // Open Up-Next Peek with `g p` -> waiting list opens, stays in timeline pane, row 0 active.
    await userEvent.keyboard("gp");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-testid="bot-triage-waiting-list"]'),
      ).not.toBeNull();
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Urgent PR review needed");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
    });

    // Move down with `j`, back up with `k`, and Escape closes Peek cleanly in Normal timeline mode.
    await userEvent.keyboard("j");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Nightly benchmark summary");
    });
    await userEvent.keyboard("k");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-triage-row-active="true"]')?.textContent,
      ).toContain("Urgent PR review needed");
    });

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-testid="bot-triage-waiting-list"]')).toBeNull();
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
    });

    // Reopen with `g p`, move to second waiting item with `t`, press Enter to open it into the feed.
    await userEvent.keyboard("gpt{Enter}");
    await vi.waitFor(() => {
      expect(openedIds).toEqual(["triage-2"]);
      expect(screen.container.querySelector('[data-testid="bot-triage-waiting-list"]')).toBeNull();
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Nightly benchmark summary");
    });

    // `g n` directly opens the remaining next waiting item and moves cursor onto its revealed section.
    await userEvent.keyboard("gn");
    await vi.waitFor(() => {
      expect(openedIds).toEqual(["triage-2", "triage-1"]);
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Urgent PR review needed");
    });
  });
});
