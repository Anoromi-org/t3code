# feat(bots): replace triage queue and bot pins with highlights

## Goal

Replace the Bot Triage Queue (`<!-- t3:item ... -->` cards, `Up next` panel, `BotTriageReactor`)
and Bot Pins (`t3_bot_pin`, `ThreadDetailsBotPins`) with a minimal, calm, Vim-friendly
**Highlights** system so bots can flag genuine blockers/decisions without card clutter while
reliably notifying the user on desktop and mobile.

## Included Changes

- **Contracts & Shared (`packages/contracts`, `packages/shared`)**:
  - Replaced `bot.pins` / `bot.triageItems` / `bot.triageQueueEnabled` with `bot.highlights`
    (`OrchestrationV2BotHighlight`) and `thread.bot.highlights.resolve` (keeping legacy bot JSON
    backward-compatible on decode).
  - Added `@t3tools/shared/botHighlights` for parsing `<!-- t3:highlight --> ... <!-- /t3:highlight -->`
    blocks, preserving code spans/identifiers and image-only highlights, stripping legacy
    `<!-- t3:item ... -->` comments, and matching citations against highlights using `prefix`,
    `suffix`, and offset context.
  - Updated `packages/shared/src/agentAwareness.ts` so bot threads emit a `"Highlight"` completion
    with snippet `detail` when a completed run produces open highlights while staying silent on
    routine unhighlighted turns.
- **Server & Relay (`apps/server`, `infra/relay`)**:
  - Removed `BotTriageReactor` and `t3_bot_pin` / `t3_bot_unpin` / `t3_bot_pins_list` MCP tools
    while keeping `t3_bot_ask_user` intact.
  - Added highlight extraction on completed bot runs, mid-turn streaming citation reconciliation,
    auto-clear on cited user replies (preserving newly bound `activeProviderThreadId`), manual
    single/all resolution, checkpoint rollback pruning, and idempotent startup recovery.
  - Added Fork migration 6 (`UnsuppressWaitingBotTriageRuns`) to unsuppress legacy
    `triageSuppressed` runs with unrevealed waiting triage items so no historical decisions are
    hidden after upgrade.
  - Updated `AgentAwarenessRelay` and `infra/relay/src/agentActivity` so highlighted bot turns
    publish immediately (surviving queued follow-up wakes and avoiding duplicate pushes on partial
    dismissal) and carry the highlight snippet into mobile push and Live Activity alert bodies
    without altering ordinary completion notifications.
  - Updated `<t3_bot_instructions>` to instruct bots to wrap only genuine blockers/decisions in
    `<!-- t3:highlight --> ... <!-- /t3:highlight -->`.
- **Web, Desktop, Mobile & i18n (`apps/web`, `apps/mobile`, `apps/mobile-nitro`)**:
  - Rendered highlighted blocks in-chat with a `2px` left margin accent border (`var(--warning)`)
    and zero boxes, pills, or inline buttons; stripped raw bot markers from copy, thread-find,
    Read Aloud, and reply fallback text.
  - Replaced `ThreadDetailsBotPins` and `BotTriageQueue` with a compact 1-line right-rail
    `Highlights` stepper (`[ | Highlights  N | ↑ | ↓ ]`) supporting repeated click stepping up,
    `↓` / `Shift+Click` backwards, Zen-mode reveal, history paging, and context-menu clear
    current/all; wired Vim `[h`, `]h`, `dh` + cursor landing onto the highlighted block (and back
    to bottom) for immediate `c` citing.
  - Replaced sidebar/header pin/triage badges with a calm numeric open-highlight count across web,
    `apps/mobile`, and `apps/mobile-nitro`, surfaced highlight snippets in iOS Live Activity
    widgets, fired desktop OS notifications on new highlights only, and updated all 11 i18n
    catalogs.

## Validation Coverage

- `packages/shared/src/botHighlights.test.ts` and `agentAwareness.test.ts` cover marker parsing,
  legacy `<!-- t3:item -->` stripping, image-only blocks, citation disambiguation, and awareness
  projection.
- `infra/relay/src/agentActivity/agentActivityPolicy.test.ts`, `AgentActivityPublisher.test.ts`,
  and `apps/server/src/relay/AgentAwarenessRelay.test.ts` cover relay push/Live Activity snippets
  and ordinary notification preservation.
- `apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts`, `BotWatchReactor.test.ts`,
  `ProjectionStore.test.ts`, `Sqlite.test.ts`, and `ForkCompatibility.test.ts` cover extraction,
  cited auto-clear, manual resolution, and Fork migration 6 backward compatibility.
- `apps/web/src/components/ThreadNotificationCoordinator.logic.test.ts`,
  `ThreadDetailsBotHighlights.logic.test.ts`, `ThreadDetailsBotHighlights.browser.test.tsx`, and
  `apps/web/src/vim/VimMode.browser.test.tsx` cover desktop notifications, stepper/history logic,
  and Vim `[h`/`]h`/`dh`/`c` workflows, plus a live browser verification pass in dark and light
  modes.
