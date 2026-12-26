# fix(bots): batch queued bot-watch wakes, defer background-waiting turns, prune stale wakes, and fix queued working timer

## Goal

Stop `[Bot watch]` wake floods from watched threads with background work or backlogs, and fix multi-hour Working timers on promoted queued bot wakes.

## Included Changes

- Structured, coalescable `MonitorBotWatchEntry` metadata on monitor notifications, wire-compatible with older backlogs.
- `BotWatchReactor` defers routine `turn_finished` wakes while a watched thread holds completion-blocking background work, and still wakes immediately on failures, pending requests and user-action waits.
- Queued bot-watch wakes batch into one pending queued run per bot, pruned on unwatch, ignore or bot config edits, and reconciled at queue drain.
- Promoted queued runs stamp a fresh `workStartedAt`, so Working timers start when execution begins.

## Validation Coverage

- `BotWatchReactor.test.ts`, `Orchestrator.control-reads.test.ts`, `entities.test.ts`, `threadExecution.test.ts`.
