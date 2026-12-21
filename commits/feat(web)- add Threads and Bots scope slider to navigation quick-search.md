# feat(web): add Threads and Bots scope slider to navigation quick-search

## Goal

Add a persistent **Threads | Bots** segmented scope slider to the `Mod+E` navigation quick-search menu (`NavigationCommandMenu`) so regular threads/projects and bot threads stay cleanly separated, switchable via `ArrowLeft`/`ArrowRight` or click, with server-side FTS5 and older-settled search scoped before result limits.

## Included Changes

- `packages/contracts/src/orchestrationV2.ts`:
  - Add `OrchestrationV2SearchBotFilter` (`"exclude" | "only"`) and optional `botFilter` on `OrchestrationV2SearchThreadsInput` (backwards-compatible with older servers).
- `packages/client-runtime/src/state/threadSearch.ts`:
  - Add optional `botFilter` to `ThreadSearchScope` and forward it through `createThreadSearchResultsAtomFamily` so each scope caches and queries independently.
- `apps/server/src/orchestration-v2/ThreadSearch.ts`:
  - Apply `botFilter` in SQL (`messageHitsQuery`, `olderSettledTitleCandidatesQuery`, `olderSettledIds`) before the 50-match message limit and older-settled title limits so high-volume regular threads cannot crowd out bot matches (or vice versa).
- `apps/web/src/components/NavigationCommandMenu.logic.ts`:
  - Add `NavigationCommandScope` (`"threads" | "bots"`), `localStorage` persistence helpers (`t3code:navigation-command-scope:v1`) with safe fallback to `"threads"` when storage is unavailable or throws, and `resolveNavigationScopeArrowKey` for empty-query and text-boundary caret switching.
  - Scope `buildNavigationCommandResults` using `effectiveThreadBot(thread) !== undefined`: `"threads"` returns regular threads + projects; `"bots"` returns bot threads only, keeping ranking and FTS5 content-snippet matching in both scopes.
- `apps/web/src/components/NavigationCommandMenu.tsx`:
  - Render a compact two-option segmented slider (`Threads` | `Bots`) with a one-shot CSS `transform` thumb transition (`motion-reduce:transition-none`) in the header, wrapping cleanly on narrow viewports with zero horizontal overflow.
  - Handle `ArrowLeft`/`ArrowRight` scope switching (immediate when query is empty, boundary-only when query is non-empty, ignoring modifier keys and IME composition), keep search input focused on segment clicks, show `BotIcon` for bot rows, update placeholder/empty states (`Search bots`, `No matching bots.`, `No bots.`), pass `{ botFilter }` to `useThreadSearch`, and add the `← → Switch` hint in `CommandFooter`.
- `apps/web/src/i18n/translations/*.json`:
  - Regenerate and translate all 7 new web strings across all 11 catalogs (`en`, `de`, `es`, `fr`, `ja`, `ko`, `pl`, `pt-BR`, `ru`, `sv`, `zh`).

## Surface Check

- **Web & Desktop:** `NavigationCommandMenu` is shared across local web, `app.t3.codes`, and Electron desktop.
- **Mobile (`apps/mobile`, `apps/mobile-nitro`):** Neither mobile app has the `Mod+E` `NavigationCommandMenu` (mobile uses `CommandPalette` for hardware keyboard `Cmd+K` and inline sidebar/home search), so no mobile UI changes were needed.
- **Contracts & Server:** `botFilter` is optional on `OrchestrationV2SearchThreadsInput` and filtered locally as well, preserving compatibility with remote/older servers.

## Validation Coverage

- `apps/web/src/components/NavigationCommandMenu.logic.test.ts` (17/17 passed): `threads` vs `bots` filtering, `effectiveThreadBot` eligibility (excluding delegated threads from bots), FTS5 snippet matching in both scopes, caret/arrow resolution, and storage fallback.
- `apps/web/src/components/NavigationCommandMenu.browser.test.tsx` (9/9 passed): also fixed pre-existing `useVisibleThreadShells` mock wiring; verifies `ArrowLeft`/`ArrowRight` switching (empty query, mid-text caret, start/end boundaries), click keeping input focus, `Enter` opening selected bot, persistence across close/reopen and unmount/remount, and bot empty states.
- `apps/server/src/orchestration-v2/ThreadSearch.test.ts` (18/18 passed) & `packages/client-runtime/src/state/threadSearch.test.ts` (10/10 passed): verifies `botFilter: "only"` and `"exclude"` apply before the 50-result message limit and in older-settled searches.
- `apps/web/src/reactCompilerCoverage.test.ts`: verified `NavigationCommandMenu.tsx`, `NavigationCommandMenu.logic.ts`, and `NavigationCommandMenuControl.tsx` compile cleanly.
- `vp run check` on all 8 touched code/test files (0 errors, 0 warnings), `vp run i18n:check` (passed), and `codex review --uncommitted` (resolved P2 server-scope limit finding; second pass clean).
- Real-app verification against an isolated `$PWD/.t3` `vp run dev` server: verified light mode, dark mode, 360px narrow viewport (no horizontal overflow), click focus retention, `ArrowLeft`/`ArrowRight` switching, and persistence across close/reopen and full page reload.
