# fix(bots): land highlight jumps smoothly and exactly

## Goal

Stepping to a Bot Highlight (docked bar `↑`/`↓`, header badge, command palette, Vim `[h`/`]h`)
should glide once and land on the highlighted block itself, without the stop-and-jump scrolling
or late shift seen on long threads.

## Included Changes

- **Highlight jump positioning (`apps/web/src/components/chat/MessagesTimeline.tsx`)**:
  - The jump request now stays active until the highlight has settled. Previously it was
    cleared as soon as a native smooth `scrollTo` started, which re-enabled visible-content
    anchoring, end following, history auto-load, and a list data refresh in the middle of the
    animation, so each one moved the scroll position and cancelled the browser's smooth scroll.
  - Scrolling goes through LegendList (`scrollToIndex` / `scrollToOffset`) instead of writing
    the scroll node directly, so the list owns the animation while it measures rows.
  - When the highlight isn't mounted or its row isn't measured yet, the list hops to the row
    instantly, waits until the row is measured, then measures the exact `[data-bot-highlight-id]`
    block and glides to it once. Later passes absorb rows measured during the glide (gliding
    again only for corrections over 48px) and repeat until the highlight is within 1px of its
    margin (bounded), mirroring the citation jump in `AssistantCitationSource.tsx`.
  - Vim's cursor is handed over only after a confirmed landing. A highlight dismissed during
    the jump (for example from another device, even while history is paging in) stops it at its
    next step instead of scrolling to its message or selecting an unrelated block. A paged-out
    highlight that resolves to its same-run or nearest fallback row still lands on that row.
  - Wheel, touch, pointer, or non-modifier key input (including typing in the composer) cancels
    a pending jump, including while earlier history is still paging in, and leaves the position
    and Vim cursor to the reader. A newer jump request, from this window or a thread pop-out
    sharing the store, stops the older one at its next step.
  - A highlight already comfortably in view is not moved. Reduced motion makes every pass
    instant. Both the highlight and jump-to-bottom paths read it from the owner window.

## Validation Coverage

- Existing `BotHighlightsBar.browser.test.tsx`, `BotHighlightsBar.logic.test.ts`,
  `VimMode.browser.test.tsx`, `MessagesTimeline.browser.test.tsx`, and
  `MessagesTimeline.logic.test.ts` pass unchanged. Tests kept: none (the scroll timing depends on
  real layout measurement, which the browser tests do not reproduce).
- Real-app check on a 12-run bot thread with 7 highlights, including paged-out history, with
  frame-by-frame sampling over 11 steps (older and newer): every step settled at the 64px margin
  and stayed there, in 175ms–1.0s with no direction reversals. The largest single-frame move was
  158px, apart from the intended instant hop to a freshly paged-in row. The previous code took
  1.0–1.8s to settle, reversed direction up to twice per step, and moved up to 457px in a single
  frame.
- With reduced motion, each step landed at 64px in one instant move, plus at most one instant
  correction once rows above were measured. A wheel scroll during a glide stopped the jump at the
  reader's position.
- Verified with `vp fmt`, `vp run check` on both touched files, and `vp run knip:check`.
