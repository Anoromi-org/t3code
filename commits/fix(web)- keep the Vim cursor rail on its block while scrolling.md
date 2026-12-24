# fix(web): keep the Vim cursor rail on its block while scrolling

## Goal

After a Bot Highlight jump hands the Vim cursor to the highlighted block, wheel-scrolling a long
thread should carry the cursor rail and band with that block. On busy threads they trailed the
content for several frames, so they sat beside the previous message or bot pill and then snapped
back.

## Included Changes

- **Vim overlay host (`apps/web/src/vim/timelineBlocks.ts`)**: The rail and band layer now lives
  inside the timeline scroller and is positioned in scroll-content coordinates. Before, it sat in
  the non-scrolling viewport wrapper, and the main thread repositioned it on each `scroll` event.
  Chromium scrolls wheel and smooth scrolls on the compositor, so the content moved immediately
  while the overlay waited for the main thread, which can take several frames while LegendList
  mounts and measures rows. Because the layer now scrolls with the rows, threaded scrolling moves
  both together. A layer left in the old host is replaced.
- **Scroller containing block (`apps/web/src/components/chat/MessagesTimeline.tsx`)**: The
  `.messages-timeline-scroll` node is `relative`, so the layer's origin is the scrolled content.
  No other descendant was positioned against an ancestor outside the scroller.
- **Overlay layer CSS (`apps/web/src/index.css`)**: The layer is a zero-height origin
  (`top/left: 0`, `width: 100%`, `height: 0`) instead of `inset: 0` with `overflow: hidden`, which
  would clip bands below the first screen of content. Absolute boxes inside the scroller count
  toward its scroll range, so the band and rail are clamped in JS to the bottom of the list
  content and hidden when nothing remains. Otherwise a block clipped inside a collapsed message, which reports its full height,
  could stretch the timeline into empty space.
- **Overlay mutations (`apps/web/src/vim/useVimTimelineController.ts`)**: The scroller's
  MutationObserver ignores records that only insert or remove the overlay layer. Repainting the
  cursor therefore doesn't schedule a second overlay sync.

## Validation Coverage

- `VimMode.browser.test.tsx` now asserts that the rail renders inside `.messages-timeline-scroll`
  and spans the cursor block within 2px. Like the real scroller, its fixture scrollers are
  `relative` and wrap their rows in one content element. The assertion fails without this change. `MessagesTimeline.browser.test.tsx` and
  `timelineScrollAnchoring.test.tsx` pass unchanged.
- Real-app check on a seeded bot thread with Vim mode (`andrii-vim`): step to a highlight, then
  run smooth scroll steps while the main thread is busy. Before the change, the rail stayed next
  to the previous block for about 700ms per step. After it, the rail and band stay aligned with
  the highlighted block on every frame, with the rail 12px left of the lane and the band within
  3px of the block. `scrollHeight` matched the bottom of the list content.
- Verified with `vp fmt`, `vp run check` on the touched files, and `vp run knip:check`.
