# fix: harden bot triage, fork migrations, mute roll-ups, and Vim mode

## Goal

Resolve correctness, migration, performance, pop-out, and edge-case bugs identified across three
rounds of multi-model and `codex review` audits of the recent `555bbfe930..HEAD` commits (Bot Triage
Queue, multi-bot ownership, per-thread mute, inline bot pin undo, scheduled-task catch-up, and Vim
mode).

## Included Changes

- Persistence & Fork Migrations (`apps/server/src/persistence/`):
  - Added Fork Migration 5 (`BotTriageIndexes`) creating partial indexes
    `orchestration_v2_projection_runs_triage_suppressed_idx` and
    `orchestration_v2_projection_turn_items_triage_card_idx`.
  - Updated `Sqlite.ts` and `Migrations.ts` (`hasPendingForkMigrations`) so databases already at
    `BUILD_MIGRATION_HEAD` execute pending fork migrations on startup (while enforcing
    `layerCliConfig` ownership checks) and always pair `DATABASE_MIGRATIONS_STARTED_MESSAGE` with
    `DATABASE_MIGRATIONS_FINISHED_MESSAGE` across concurrent runners.
- Bot Triage Queue, SQLite Projections & Orchestration (`packages/contracts/src/orchestrationV2.ts`,
  `packages/shared/src/botTriage.ts`, `orchestrationV2Timeline.ts`, `packages/client-runtime/src/state/threadHistoryMerge.ts`,
  `apps/server/src/orchestration-v2/`, `apps/server/src/mcpApps/McpAppModelContext.ts`):
  - Stripped `triageItems` from `OrchestrationV2ThreadShell.bot` wire payloads to avoid ~60 KB shell
    broadcasts per bot update; preserved image-only triage sections and exempted human-steered wakes.
  - Allocated `thread_end` opened triage cards in `[base + 900_000, base + 999_999]` (normal run
    items in `[base, base + 899_999]`) so opened cards never interleave with active/queued runs.
  - Tracked `triageSourceRunId` on revealed cards/visuals, hiding rolled-back cards across full,
    windowed (preserving Migration 139 covering scans), fork-inherited (including `v1_import` forks),
    shell count, and client history-merge paths; pruned/rewound `triageItems` and `triageLastRunId`
    atomically on checkpoint rollback.
  - Added `triageEnabledAt` (including JSON codec) and ordinal baseline seeding on enable/re-enable,
    indexed `listUnprocessedBotTriageRuns`, per-bot `KeyedLock.make` serialization, startup/live
    reconciliation barrier, and bounded retry in `BotTriageReactor`.
  - Fixed `McpAppModelContext` deduplication/source cleanup/rollback filtering for revealed MCP apps.
- Multi-bot Launches, Mute Roll-ups & Scheduled Catch-up (`apps/server/src/orchestration-v2/ThreadLaunchService.ts`,
  `apps/server/src/mcp/`, `apps/server/src/relay/AgentAwarenessRelay.ts`,
  `apps/server/src/scheduledTasks/ScheduledTaskService.ts`, `packages/client-runtime/src/state/threadShell.ts`,
  `apps/web/src/components/ThreadNotificationCoordinator.tsx`, `BotConfigDialog.tsx`,
  `ThreadDetailsBotPins.tsx`, `ThreadDetailsBotPins.logic.ts`, `apps/web/src/session-logic.ts`):
  - Propagated auto-watch registration errors and persisted preparation failure via `failPreparedRun`.
  - Deduplicated `notifyWhenLaunchEnds` against `BotWatchReactor` only for local watched
    `completed`/`failed` runs while preserving `interrupted`/`cancelled`, unwatched, and remote wakes.
  - Excluded muted/bot-watched children from live `waitingUser` alerts and web/desktop notification
    roll-ups (`notificationSubagentRequestsAtom`), and tracked effective mute state in notification
    fast paths and async presentation.
  - Preserved stored scheduled-task `catchUp` when omitted by older clients and emitted explicit
    `catchUp: false` from web/mobile/mobile-nitro clients.
  - Resolved bot pin jumps to revealed triage cards via `triageSourceRunId` and
    `botTriageCardSourceMessageId`; guarded bot pin undo against concurrently recreated pin IDs.
- Vim Mode & Bot Triage UI (`apps/web/src/vim/`, `apps/web/src/components/chat/`,
  `apps/web/src/components/ChatView.tsx`, `ThreadPopoutHost.tsx`, `apps/web/src/index.css`):
  - Coordinated `Escape` precedence between `useChatShortcuts` and Vim (`hasVimEscapeHandler`),
    isolated embedded side-chat Escape across `useChatShortcuts`, `VimModeHost`, `vimEngine`, and
    `composerCommandKey`, and skipped overlay DOM scans on ordinary editable keystrokes.
  - Handled LegendList virtualization gaps and DOM-mounted zero-block rows across `moveBlock`,
    `jumpAssistantTurn`, and `jumpCodeOrFold`; added grapheme-safe Unicode navigation with ASCII fast
    path and cached grapheme boundaries in `vimText.ts`; timed out numeric prefixes and passed
    unmatched modified shortcuts through.
  - Scoped pop-out focus/document/Node checks, per-thread BotTriageQueue preview/reveal state,
    ID-based Peek selection, opening lock, composer-aware card reveal scrolling, and `@variant dark`.

## Validation Coverage

- `vp run check` (0 errors, 0 warnings across all touched files), `vp run i18n:check`, `vp run knip:check`.
- Server tests: `ProjectionStore.test.ts` (67/67 including `EXPLAIN QUERY PLAN` for both new partial
  indexes), `Orchestrator.control-reads.test.ts` (33/33), `ForkCompatibility.test.ts` (17/17),
  `Sqlite.test.ts` (6/6 including `BUILD_MIGRATION_HEAD` fork-migration regression), `Migrations.test.ts`
  (6/6), `ThreadLaunchService.test.ts`, `BotWatchReactor.test.ts`, `handlers.test.ts`,
  `McpAppModelContext.test.ts`, `AgentAwarenessRelay.test.ts`, `ScheduledTaskService.schedule.test.ts`.
- Shared, client-runtime, web & mobile tests: `botTriage.test.ts`, `orchestrationV2Timeline.test.ts`,
  `threadShell.test.ts`, `threadHistoryMerge.test.ts`, `ThreadDetailsBotPins.logic.test.ts`,
  `ThreadDetailsBotPins.browser.test.tsx`, `ThreadNotificationCoordinator.logic.test.ts`,
  `ThreadNotificationCoordinator.badge.browser.test.ts`, `vimEngine.test.ts`,
  `VimMode.browser.test.tsx`, `useChatShortcuts.browser.test.tsx`, `reactCompilerCoverage.test.ts`
  (1,690/1,690), `scheduledTasksSettings.logic.test.ts`, `scheduledTaskDraft.test.ts`,
  `scheduledTaskForm.test.ts`.
- Multi-round `codex review` + independent multi-model audits (Codex/Astra, Gemini, Claude Opus).
