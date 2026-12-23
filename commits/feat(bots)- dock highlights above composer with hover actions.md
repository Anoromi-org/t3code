# feat(bots): dock highlights above composer with hover actions

## Goal

Move Bot Highlights out of the right-hand Thread Details rail into a single-line tray docked
directly above the chat composer, add quiet hover-only dismiss/reply micro-actions on highlighted
blocks in the timeline, and harden citation-to-highlight matching across all three cite paths
(`Reply`, Vim `c`, and mouse-select Cite) so highlights clear reliably only on send.

## Included Changes

- **Composer-Docked Bot Highlights Tray (`apps/web`)**:
  - Removed `ThreadDetailsBotHighlights` and the `"pins"` item/block from `ThreadDetailsPanel`
    and `threadDetailsItems.ts`, and removed right-rail-only `showBotHighlightsPanel` helpers.
  - Added `BotHighlightsBar` (`BotHighlightsBar.tsx` / `BotHighlightsBar.logic.ts`) mounted
    directly above `<ComposerSurface.Shell>` in `ChatView.tsx` (hidden when non-bot, zero open
    highlights, or draft hero state; works when the right rail is collapsed or in Zen mode).
  - Rendered a single-line tray with the `2px` `bg-warning` accent bar, `Highlights`, tabular
    count (`1 / N` when active or `N` when unstepped), `·`, and a single-line truncated snippet
    on the left, paired with the right-side action cluster in exact `[ ↑ | ↓ | ✓ | ↩ Reply ]`
    order (auto-advancing to the next open highlight on dismiss, `Shift+Click` / context menu
    clear-all, and narrow-viewport icon-only `Reply` fallback).
  - Updated `ChatHeader` badge clicks and the `CommandPalette` `"Jump to bot highlight"` action
    to step directly to the next open highlight via `stepNextBotHighlight`.
- **In-Chat Hover Micro-Actions (`apps/web`)**:
  - Kept highlighted blocks calm at rest (`2px` `var(--warning)` left accent border placed inside
    row bounds so LegendList `contain: content` never clips it, with right-side gutter clearance
    for the micro-actions; zero boxes or pills) and added a subtle active tint plus top-right
    `[ ✓ | ↩ ]` micro-actions that fade in on hover, focus-within, or when stepped.
  - Isolated the micro-actions with `data-thread-find-ignore`, `select-none`, and `<Button>`
    controls so DOM text extraction, copy/paste, thread-find, Read Aloud, and Vim coordinates
    remain untouched.
- **Cite + Send Auto-Clear Audit (`packages/shared`, `apps/server`, `apps/web`)**:
  - Made `ChatComposerHandle.citeAssistantText` accept an optional `sourceAnchor` so `↩ Reply`
    (from both the docked bar and in-chat hover micro-action) inserts a real `AssistantCitation`
    chip and focuses the composer without clearing the highlight until the reply is sent.
  - Hardened `findCitedBotHighlightIndices` and added `buildBotHighlightCitationFromMarkdown` /
    `buildBotHighlightCitationFromSnippet` to handle balanced-parenthesis markdown links, nested
    bold/italic, inline code containing markdown/escape characters, nested lists and task
    checkboxes, markdown tables, file-link chip path shortening, truncated snippets, and
    image-only highlights without false positives on plain prose.
  - Fixed mid-turn streaming pre-cite reconciliation in `Orchestrator.ts` to compare against the
    assistant message's `createdAt` (and user message's `updatedAt` for edited queued messages)
    and wired `queued-run.edit` into `emitCitedBotHighlightResolutions` so citations added while
    editing a queued message auto-clear highlights reliably.
  - Regenerated and translated all 11 web i18n catalogs.

## Validation Coverage

- `packages/shared/src/botHighlights.test.ts` covers rich markdown links, inline code symbols,
  nested bold/italic, multi-line checkbox lists, tables, file-chip path shortening, full-highlight
  `Reply` citations, truncated snippets, and image-only highlights.
- `apps/web/src/components/chat/BotHighlightsBar.logic.test.ts`,
  `apps/web/src/components/chat/BotHighlightsBar.browser.test.tsx`,
  `apps/web/src/components/chat/threadDetailsItems.test.ts`, and
  `apps/web/src/vim/VimMode.browser.test.tsx` cover stepping, `[ ↑ | ↓ | ✓ | ↩ Reply ]` and
  `[ ✓ | ↩ ]` ordering, dismiss auto-advance, cite-without-clearing, DOM isolation, and Vim
  `[h`/`]h`/`dh`/`c` integration.
- `apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts` covers server-side
  highlight extraction, cite+send auto-clear, and manual resolution.
- Verified with `vp fmt`, `vp run check` on touched files, `vp run i18n:check`, `vp run knip:check`,
  `reactCompilerCoverage.test.ts`, and a real-app browser check in light and dark modes.
