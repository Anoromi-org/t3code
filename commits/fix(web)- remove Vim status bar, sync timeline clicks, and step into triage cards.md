# fix(web): remove Vim status bar, sync timeline clicks, and step into triage cards

## Goal

Refine Vim Mode based on live usage: remove the unwanted bottom status bar, keep the Vim timeline
cursor synchronized with direct clicks inside the timeline, and allow stepping down past the final
timeline block straight into Bot Triage Up-Next cards (and back up).

## Included Changes

- Remove bottom status strip (`VimStatusStrip.tsx`):
  - Delete `apps/web/src/vim/VimStatusStrip.tsx`, remove its mount point from `VimModeHost.tsx`
    (keeping `?` cheatsheet dialog intact), and drop now-unused `pendingKeysStore` /
    `getVimPendingKeysStore` from `vimEngine.ts`.
  - Revert `--vim-status-height` viewport/sidebar height offsets in `AppSidebarLayout.tsx`,
    `ThreadRouteView.tsx`, `_chat.tsx`, and `ui/sidebar.tsx`.
  - Regenerate web i18n catalogs to drop removed status-bar strings.
- Timeline click-to-select (`timelineBlocks.ts`, `useVimTimelineController.ts`):
  - Add `findTimelineBlockFromClick` and owner-window-scoped `pointerdown`/`click` handling so
    clicking any timeline block/line updates Vim's active cursor and cobalt gutter rail without
    scrolling, working from both Normal and Insert modes and across main and pop-out windows.
  - Guard interactive elements (links, buttons, inputs, disclosures, copy buttons, citation chips)
    and non-collapsed drag text selections so native clicks and text selection remain untouched.
- Seamless timeline-to-triage stepping (`useVimTimelineController.ts`, `BotTriageQueue.tsx`,
  `vimActionsBridge.ts`):
  - Stepping down in Normal mode from the last visible timeline block (once any tall final block
    has finished scrolling into view) opens Bot Triage Up-Next Peek on the first waiting card with
    its live in-thread spring preview and hides the timeline cursor while browsing cards.
  - Stepping up from the first waiting card closes Peek, smoothly restores scroll, and lands the
    Vim cursor back on the last timeline block while keeping `Enter` and `Escape` intact.

## Validation Coverage

- `apps/web/src/vim/VimMode.browser.test.tsx`: verifies no bottom status strip is rendered,
  timeline clicks update the Vim cursor from Insert and Normal modes without hijacking buttons,
  links, or drag selections, and stepping down past the last timeline block enters Up-Next cards
  and steps back up from card 0.
- `apps/web/src/vim/vimEngine.test.ts`: all 10 unit tests pass.
- `vp run check` on all touched files, `vp run knip:check`, `vp run i18n:check`, and `codex review`
  clean.
