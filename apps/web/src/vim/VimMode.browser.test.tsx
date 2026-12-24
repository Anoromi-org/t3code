import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotHighlight } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef, useState } from "react";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../test/render";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "../hooks/useSettings";
import type { AssistantCitationSourceAnchor } from "../lib/assistantTextSelection";
import {
  computeNewerHighlightStep,
  computeOlderHighlightStep,
  orderBotHighlightsNewestFirst,
} from "../components/chat/BotHighlightsBar.logic";
import { useFocusComposerOnThreadOpen } from "../components/chat/useFocusComposerOnThreadOpen";
import { VimModeHost } from "./VimModeHost";
import {
  notifyVimHighlightBottomLanded,
  notifyVimHighlightLanded,
  registerBotHighlightsVimBridge,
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
              className="messages-timeline-scroll relative h-full overflow-y-auto"
              tabIndex={-1}
              data-workspace-focus-default=""
            >
              <div>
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
      // Inside the scroller, so threaded scrolling carries the rail with its block.
      const rail = screen.container.querySelector<HTMLElement>(
        '.messages-timeline-scroll [data-vim-gutter-rail="true"]',
      );
      expect(rail).not.toBeNull();
      const railRect = rail!.getBoundingClientRect();
      const paragraphRect = firstParagraph.getBoundingClientRect();
      expect(Math.abs(railRect.top - paragraphRect.top)).toBeLessThanOrEqual(2);
      expect(Math.abs(railRect.bottom - paragraphRect.bottom)).toBeLessThanOrEqual(2);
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

  it("steps through bot highlights with [h and ]h, lands Vim cursor on highlighted block for c cite, and clears with dh", async () => {
    resetVimRuntimeState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, vimKeyset: "andrii-vim" });

    const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 20, 9, minute));
    const initialHighlights: ReadonlyArray<OrchestrationV2BotHighlight> = [
      {
        id: "msg-h1#0",
        messageId: MessageId.make("msg-h1"),
        runId: RunId.make("run-h1"),
        index: 0,
        snippet: "Approve overnight PR #42 merge?",
        createdAt: at(1),
      },
      {
        id: "msg-h2#0",
        messageId: MessageId.make("msg-h2"),
        runId: RunId.make("run-h2"),
        index: 0,
        snippet: "Confirm staging secret rotation.",
        createdAt: at(2),
      },
    ];
    const cited: Array<AssistantCitation> = [];
    const dismissed: string[] = [];
    let bottomJumps = 0;

    function BotHighlightsVimHarness() {
      const viewportRef = useRef<HTMLDivElement>(null);
      const composerRef = useRef<HTMLTextAreaElement>(null);
      const [highlights, setHighlights] = useState(initialHighlights);
      const activeIdRef = useRef<string | null>(null);
      const highlightsRef = useRef(highlights);
      useEffect(() => {
        highlightsRef.current = highlights;
      }, [highlights]);

      useEffect(() => {
        const unregisterTimeline = registerTimelineVimBridge({
          getViewport: () => viewportRef.current,
          getThreadRef: () => TEST_THREAD_REF,
          getThreadKey: () => "bot-highlight-thread",
          getListRef: () => null,
          getRows: () => [],
          collapseAllFolds: () => {},
          expandAllFolds: () => {},
        });
        const unregisterChat = registerChatVimBridge({
          focusComposer: () => {
            composerRef.current?.focus();
            return true;
          },
          citeAssistantText: (citation) => {
            cited.push(citation);
            composerRef.current?.focus();
            return true;
          },
          openDetails: () => {},
          openThreadFind: () => false,
          isThreadFindOpen: () => false,
          closeThreadFind: () => false,
        });
        const unregisterHighlights = registerBotHighlightsVimBridge({
          hasHighlights: () => highlightsRef.current.length > 0,
          stepOlder: () => {
            const ordered = orderBotHighlightsNewestFirst(highlightsRef.current);
            const decision = computeOlderHighlightStep(ordered, activeIdRef.current);
            if (decision.kind !== "highlight") return false;
            activeIdRef.current = decision.highlight.id;
            queueMicrotask(() =>
              notifyVimHighlightLanded(decision.highlight.messageId, decision.highlight.id),
            );
            return true;
          },
          stepNewer: () => {
            const ordered = orderBotHighlightsNewestFirst(highlightsRef.current);
            const decision = computeNewerHighlightStep(ordered, activeIdRef.current);
            if (decision.kind === "none") return false;
            if (decision.kind === "bottom") {
              activeIdRef.current = null;
              bottomJumps += 1;
              queueMicrotask(() => notifyVimHighlightBottomLanded());
              return true;
            }
            activeIdRef.current = decision.highlight.id;
            queueMicrotask(() =>
              notifyVimHighlightLanded(decision.highlight.messageId, decision.highlight.id),
            );
            return true;
          },
          dismissHighlight: (highlightId) => {
            dismissed.push(highlightId);
            if (activeIdRef.current === highlightId) activeIdRef.current = null;
            setHighlights((current) => current.filter((h) => h.id !== highlightId));
          },
        });
        return () => {
          unregisterHighlights();
          unregisterChat();
          unregisterTimeline();
        };
      }, []);

      const openIds = new Set(highlights.map((h) => h.id));

      return (
        <div className="flex h-dvh w-full flex-col">
          <div data-workspace-area="conversation" className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={viewportRef}
              data-assistant-citation-viewport="true"
              className="relative h-full overflow-auto p-4"
            >
              <div
                className="messages-timeline-scroll relative h-full overflow-y-auto"
                tabIndex={-1}
                data-workspace-focus-default=""
              >
                <div>
                  <div
                    data-timeline-row-id="msg-h1"
                    data-timeline-row-kind="message"
                    data-message-id="msg-h1"
                    data-message-role="assistant"
                  >
                    <div
                      data-assistant-citation-source={MessageId.make("msg-h1")}
                      data-assistant-citation-environment={TEST_THREAD_REF.environmentId}
                      data-assistant-citation-thread={TEST_THREAD_REF.threadId}
                    >
                      <p>Routine check 1.</p>
                      {openIds.has("msg-h1#0") ? (
                        <div
                          data-bot-highlight-id="msg-h1#0"
                          data-bot-highlight-active="true"
                          className="bot-highlight-block"
                        >
                          <p>Approve overnight PR #42 merge?</p>
                        </div>
                      ) : (
                        <p>Approve overnight PR #42 merge?</p>
                      )}
                    </div>
                  </div>
                  <div
                    data-timeline-row-id="msg-h2"
                    data-timeline-row-kind="message"
                    data-message-id="msg-h2"
                    data-message-role="assistant"
                  >
                    <div
                      data-assistant-citation-source={MessageId.make("msg-h2")}
                      data-assistant-citation-environment={TEST_THREAD_REF.environmentId}
                      data-assistant-citation-thread={TEST_THREAD_REF.threadId}
                    >
                      <p>Routine check 2.</p>
                      {openIds.has("msg-h2#0") ? (
                        <div
                          data-bot-highlight-id="msg-h2#0"
                          data-bot-highlight-active="true"
                          className="bot-highlight-block"
                        >
                          <p>Confirm staging secret rotation.</p>
                        </div>
                      ) : (
                        <p>Confirm staging secret rotation.</p>
                      )}
                      <p>Trailing routine note.</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div data-workspace-area="composer" className="border-t p-2">
            <textarea ref={composerRef} data-testid="composer-editor" aria-label="Reply" />
          </div>
          <VimModeHost />
        </div>
      );
    }

    await using screen = await render(<BotHighlightsVimHarness />, { router: false });
    expect(getVimRuntimeStore().get().mode).toBe("normal");
    expect(getVimRuntimeStore().get().pane).toBe("timeline");

    // Wait for initial cursor on the trailing block.
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Trailing routine note.");
    });

    // `[h` steps up to the newest highlight (`msg-h2#0`) and lands cursor directly on it.
    await userEvent.keyboard("[[h");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Confirm staging secret rotation.");
    });

    // `[h` again steps up to the older highlight (`msg-h1#0`).
    await userEvent.keyboard("[[h");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Approve overnight PR #42 merge?");
    });

    // Pressing `c` immediately cites the highlighted line at the cursor and enters Insert mode.
    await userEvent.keyboard("c");
    await vi.waitFor(() => {
      expect(cited.at(-1)?.text).toContain("Approve overnight PR #42 merge?");
    });

    // Return to Normal timeline mode, then `]h` steps back down to the newer highlight (`msg-h2#0`).
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(getVimRuntimeStore().get().mode).toBe("normal");
      expect(getVimRuntimeStore().get().pane).toBe("timeline");
    });
    await userEvent.keyboard("]h");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Confirm staging secret rotation.");
    });

    // `dh` clears the highlight under the cursor.
    await userEvent.keyboard("dh");
    await vi.waitFor(() => {
      expect(dismissed).toEqual(["msg-h2#0"]);
      expect(screen.container.querySelector('[data-bot-highlight-id="msg-h2#0"]')).toBeNull();
    });

    // `]h` from unstepped returns to bottom and moves Vim cursor back to the trailing block.
    await userEvent.keyboard("]h");
    await vi.waitFor(() => {
      expect(bottomJumps).toBe(1);
      expect(
        screen.container.querySelector<HTMLElement>('[data-vim-cursor="true"]')?.textContent,
      ).toContain("Trailing routine note.");
    });
  });
});
