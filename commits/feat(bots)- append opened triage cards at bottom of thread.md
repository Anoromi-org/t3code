# feat(bots): append opened triage cards at bottom of thread

## Goal

Reveal opened Bot Triage Queue cards at the bottom of the thread in the exact order the user opens
them (append-on-open, zero upward scroll jump), instead of unhiding sections in place inside older
wake messages.

## Included Changes

- Contracts (`packages/contracts/src/orchestrationV2.ts`):
  - Added optional `preview` (bounded by `BOT_TRIAGE_PREVIEW_MAX_LENGTH`) and `leadPending` to
    `OrchestrationV2BotTriageItem` / `OrchestrationV2BotTriageItemDraft`.
  - Added optional `triageSuppressed` to `OrchestrationV2Run`.
  - Added optional `triageItemId` to the `assistant_message` variant of `OrchestrationV2TurnItem`.
- Server (`apps/server/src/orchestration-v2/`):
  - `TurnItemPositionStore`: added `placement: "thread_end"` allocating `MAX(ordinal) + 1` via a
    single indexed seek on `UNIQUE (thread_id, ordinal)` so revealed triage cards append strictly at
    the latest ordinal.
  - `BotTriageReactor`, `botTriageQueue`, and `Orchestrator`: when ingesting a wake with
    `triageQueueEnabled`, durably mark the raw wake run `triageSuppressed: true`, materialize any
    40-item-cap evicted waiting items plus the caught-up auto-revealed #1 card as bottom-appended
    `assistant_message` turn items (`triage-card:<itemId>`, `runId: null`, `triageItemId`), and
    attach non-empty wake lead text once to the first revealed card from that message.
  - `thread.bot.triage.open` loads the section's real markdown from SQLite (even if the raw wake
    aged past the client's window), appends the revealed card at the bottom, and uniformly migrates
    legacy partially-opened wakes by suppressing their raw run and materializing already-`shown`
    sections in place within their original run bucket.
  - Disabling `triageQueueEnabled` flushes remaining waiting items in priority order at the bottom
    without duplicating already-opened cards or resurrecting suppressed raw wakes.
  - `ProjectionStore`: excludes `triageSuppressed` runs only on bot threads via `item.run_id NOT IN (...)`
    (preserving `orchestration_v2_projection_turn_items_window_ordinal_idx` and zero `payload_json`
    predicates on `turn_items`), and includes revealed triage cards at or before fork cutoffs in
    `isTurnItemAtOrBeforeRun`, `retainedWindowRows`, and `effective_boundary`.
  - Search/find/read/LLM dedup: revealed cards omit duplicate `message.updated` rows so `ThreadSearch`
    (FTS5) hits once; `ThreadFind` and `t3_thread_read` (`getTimelinePage`) exclude suppressed raw
    wakes; `ContextHandoffService` and `historicalMessage` (`handoffBudget.ts`) keep seeing raw wake
    runs (`includeTriageSuppressed: true`) and skip `triageItemId` cards.
- Shared & Web (`packages/shared/src/`, `apps/web/src/components/chat/`):
  - `orchestrationV2Timeline.ts` hides `triageSuppressed` runs by default across web, desktop, and
    mobile (`packages/client-runtime`) while preserving WeakMap reference-stability caching in
    `botTriage.ts`.
  - `BotTriagePreviewSlot` renders bounded `item.preview` markdown (falling back to legacy message
    lookup), holds matching previews in place across open, and `MessagesTimeline` replaces the old
    upward `requestBotTriageJump` path with forward-only `useBotTriageRevealRequest` scrolling +
    Vim cursor landing.

## Validation Coverage

- `packages/shared/src/botTriage.test.ts` and `orchestrationV2Timeline.test.ts`: section markdown
  resolution, lead attachment, preview truncation, `triageSuppressed` visibility, and WeakMap
  reference-stability invariants.
- `apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts`: multi-wake append-on-open
  monotonic ordering, reload persistence, `ThreadFind`/`ThreadSearch`/`getTimelinePage`/LLM context
  dedup, toggle-off flush, legacy partially-opened wake compat, fork inheritance, and 40-item
  overflow eviction.
- `apps/server/src/orchestration-v2/ProjectionStore.test.ts`: covering-index query plans and fork
  pagination.
- `apps/web/src/vim/VimMode.browser.test.tsx`, `MessagesTimeline.browser.test.tsx`,
  `scrollSpring.test.ts`, and `reactCompilerCoverage.test.ts`.
