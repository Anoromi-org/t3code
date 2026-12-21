# fix(web): replace blocking bot pin removal toast with inline undo

## Goal

Replace the blocking toast shown when unpinning a bot pin with a non-blocking inline Undo control
inside the bot pins details section so rapid unpin/undo interactions stay local, survive popover
close, and remain accessible.

## Included Changes

- Web (`apps/web/src/components/chat/ThreadDetailsBotPins.tsx`):
  - Replaced toast-based removal confirmation with thread-scoped inline Undo state and bounded
    timers that survive popover close and clean up cleanly.
  - Updated translations across all locales in `apps/web/src/i18n/translations/`.

## Validation Coverage

- `apps/web/src/components/chat/ThreadDetailsBotPins.browser.test.tsx`
- `vp run i18n:check`
