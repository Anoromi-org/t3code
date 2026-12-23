# fix(bots): batch queued bot-watch wakes, skip background-waiting turns, prune stale wakes, and fix queued working timer

## Goal

Eliminate `[Bot watch]` wake floods observed on long-lived coordinator bots (such as `Bonsai experiments`) when watched threads emit rapid intermediate turns or accumulate offline/busy backlogs, and fix the bogus multi-hour `Working for` timer shown when queued bot wakes start executing.

## Included Changes

- Contracts (`packages/contracts/src/orchestrationV2.ts`):
  - Added optional `botWatch: MonitorBotWatchEntry[]` metadata (`MonitorBotWatchKind`, `MonitorBotWatchRelationship`, `MonitorBotWatchEntry`) on the `"monitor"` variant of `OrchestrationV2NotificationSource` so queued bot-watch wakes are structured, coalescable, and wire-compatible with older clients and pre-upgrade databases.
- Bot-watch wake batching & filtering (`apps/server/src/orchestration-v2/botWatchWake.ts`, `apps/server/src/orchestration-v2/BotWatchReactor.ts`):
  - Defer routine `turn_finished` wakes in `BotWatchReactor` when the watched thread is still executing or holding completion on background work (`backgroundWorkHoldsCompletion`, active subagents, awaited commands/PR watches, `blockedOnThreadWait`, or ready queued turns), delivering the deferred completion wake automatically if background work settles (`provider-thread.updated`, `turn-item.updated`, `subagent.updated`, `thread.pull-request-synced`, or `thread.pull-request-link-updated`) without starting another run, and seeding pending deferred completions on startup across server restarts. Always wakes immediately on failures, pending runtime requests, `backgroundWorkNeedsUserAction`, and unawaited commands (such as dev servers).
  - Added pure helpers to merge cross-thread bot-watch updates (at most one latest turn entry per watched thread plus each distinct pending request by `requestId`), collapse redundant `turn_finished` entries under still-pending requests, format single vs multi-thread batched `[Bot watch]` prompts, and parse legacy pre-upgrade `message:bot-watch:` wakes.
- Orchestrator queue batching, pruning, reconciliation & working timer (`apps/server/src/orchestration-v2/Orchestrator.ts`):
  - Cross-thread batching on enqueue: whenever a bot thread already has a queued bot-watch run (active run running, queue held, or ready queue waiting to drain), incoming bot-watch wakes fold atomically into that single queued bot-watch run via `message.updated` (and cancel any duplicate legacy queued bot-watch runs) rather than stacking separate queued runs or overtaking the queue out of order.
  - Immediate pruning on `thread.bot.set` and `thread.bot.watchlist.update` (`t3_bot_watchlist`): uses a bounded `runStatuses: ["queued"]` read, resolves each source thread's current `projectId` before evaluating subscription changes, prunes unwatched/ignored/unsubscribed entries immediately, and cancels queued wakes whose batch becomes empty.
  - Defense-in-depth reconciliation at queue-drain time (`startNextQueuedRunOnce`): re-validates queued bot-watch entries (including pre-upgrade legacy backlogs) against live thread shells (archive/delete/bot-conversion/watchlist/current `projectId`/multi-bot ownership), live shell + `runtimeRequests` pending requests by `requestId` (preserving synthesized `secret_request`/`link_request` prompts as well as concurrent runtime requests), and `shouldSkipCompletedTurnWake`, folding surviving entries into a single wake or cancelling stale runs with zero LLM starts.
  - Working timer fix: stopped `wakeWorkStartedAt` from chaining `workStartedAt` across independent bot-watch wakes, and stamped `workStartedAt: inheritedWorkStart.workStartedAt ?? now` when promoting queued runs in `startNextQueuedRunOnce` so web, desktop, sidebar, mobile, and mobile-nitro timers count from execution start instead of 18h-old `workStartedAt` / `requestedAt`.

## Validation Coverage

- `vp test run apps/server/src/orchestration-v2/BotWatchReactor.test.ts` (12/12).
- `vp test run apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts` (35/35, covering cross-thread batching, concurrent pending requests, immediate unwatch/ignore/config pruning, drain-time reconciliation of archived/bot-converted/resolved/legacy-backlog wakes, and fresh `workStartedAt` / `activityRunStartedAt`).
- `vp test run packages/client-runtime/src/state/entities.test.ts packages/client-runtime/src/state/threadExecution.test.ts` (30/30).
- `vp run check` on all touched files (0 errors, 0 warnings) and `vp run knip:check` (0 issues).
- Three rounds of `codex review --uncommitted` (resolved all P1/P2 findings: distinct `requestId` preservation and verification against live shell + `runtimeRequests`, bounded `runStatuses: ["queued"]` watchlist reads with current source `projectId`, dropping wakes for sources converted into bots, deferred completion wake delivery across background/PR-watch settlement + startup recovery, and batching into ready queued wakes during the drain gap).
