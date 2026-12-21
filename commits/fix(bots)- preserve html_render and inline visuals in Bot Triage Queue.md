# fix(bots): preserve html_render and inline visuals in Bot Triage Queue

## Goal

Prevent `html_render` (and other user-facing inline visual tool outputs such as `send_to_user` and
MCP apps) from flashing and disappearing in bot threads with Bot Triage Queue enabled, both for
caught-up single-card wakes and for queued/multi-card wakes materialized via append-on-open.

## Included Changes

- Contracts (`packages/contracts/src/orchestrationV2.ts`):
  - Added optional `triageItemId` to the `dynamic_tool` variant of `OrchestrationV2TurnItem` so
    bottom-appended triage visual outputs are positioned at `thread_end` and skipped by LLM
    handoff readers without duplicating the raw wake.
- Shared (`packages/shared/src/botTriage.ts`):
  - Added `botTriageOutputTurnItemId` (`triage-card:output:<sourceItemId>`).
  - Updated `botTriageFeedFilter` to detect `[Bot watch]` `notification` wakes alongside non-user
    `user_message` wakes (excluding user-authored runs that receive mid-run notifications), and to
    hide live/un-ingested wakes only when waiting items are already queued (preserving WeakMap
    reference-stability invariants and avoiding flicker on caught-up wakes).
- Server (`apps/server/src/orchestration-v2/`, `apps/server/src/mcpApps/`):
  - `botTriageQueue.ts`: kept caught-up single-item wakes unsuppressed (`suppressRun: false`) so
    their `html_render`, tool activity, `t3_bot_ask_user`, and reply remain natively visible with
    zero flash or duplication; added `isBotTriageInlineVisualItem` (matching `html_render`,
    `send_to_user`, and MCP apps while excluding routine `viewedImagePath` reads) and
    `partitionBotTriageRunVisuals` (mapping visuals to their owning triage message in before/after
    ordinal order).
  - `Orchestrator.ts` & `TurnItemPositionStore.ts`: materialized unrevealed inline visual outputs
    alongside revealed triage cards at `thread_end` across `thread.bot.triage.ingest`
    (auto-reveal/40-item eviction), `thread.bot.triage.open`, legacy partially-opened wake
    migration, and disable-triage flush, deduplicated by deterministic `triage-card:output:` ID;
    made duplicate/post-disable `thread.bot.triage.ingest` idempotent no-ops.
  - `ProjectionStore.ts`: widened fork-cutoff `triage-card:%` predicates to include `dynamic_tool`
    while keeping `orchestration_v2_projection_turn_items_window_ordinal_idx` covering plans, and
    retained pending `t3_bot_ask_user` (`user_input_request` with `status = 'running'`) in
    windowed `turnItems` even when its run is `triageSuppressed`.
  - `ContextHandoffService.ts`: skipped revealed `dynamic_tool` items with `triageItemId` in LLM
    context reads.
  - `McpAppModelContext.ts`: preserved model-context notes for revealed `triage-card:output:` MCP
    apps at or after a `/clear` fresh-context boundary while dropping pre-`/clear` notes.

## Validation Coverage

- `packages/shared/src/botTriage.test.ts` and `orchestrationV2Timeline.test.ts`: `notification`
  wake detection, user-run exclusion, caught-up vs queued hiding, `botTriageOutputTurnItemId`, and
  WeakMap reference-stability invariants.
- `apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts`: caught-up single-card
  wake with `html_render` (unsuppressed & idempotent), caught-up 2-card wake with `html_render` +
  `send_to_user` + excluded `Read(viewedImagePath)`, queued wake with `html_render` + pending
  `t3_bot_ask_user` revealed on open, reload persistence, `ThreadFind`/`ThreadSearch`/`getTimelinePage`/LLM
  dedup, and fork inheritance.
- `apps/server/src/orchestration-v2/ProjectionStore.test.ts`: covering-index query plan verification
  (`orchestration_v2_projection_turn_items_window_ordinal_idx`) with `triageSuppressed` runs,
  revealed `triage-card:output:` visuals, and running `user_input_request`.
- `apps/server/src/mcpApps/McpAppModelContext.test.ts`: pre-/post-`/clear` boundary handling for
  revealed `triage-card:output:` MCP apps.
- `apps/web/src/reactCompilerCoverage.test.ts` (1690/1690) and real-app browser walkthrough
  (`test-t3-app` against isolated `$PWD/.t3` dev server).
