# feat(bots): coordinate multi-bot ownership, auto-watch launches, and project selection

## Goal

Let dedicated `Manual only` bots and project-wide bots share the same project cleanly without cross-spamming, automatically register watch ownership when a bot launches top-level task threads, and let users choose the workspace project in the "Add bot" dialog regardless of Watch scope.

## Included Changes

- `apps/server/src/orchestration-v2/BotWatchReactor.ts` & `apps/server/src/orchestration-v2/ProjectionStore.ts`:
  - Filter out archived, deleted, and ineligible (`effectiveThreadBot === undefined`) bot threads before evaluating wake targets or ownership claims.
  - Skip `"subscribed"` (`projects` / `all_projects`) wakes when another active bot explicitly watches `sourceThread.id` (`watchedThreadIds`), while preserving explicit co-watching when multiple bots watch the same thread.
- `apps/server/src/orchestration-v2/ThreadLaunchService.ts`, `apps/server/src/mcp/toolkits/project/handlers.ts`, & `apps/server/src/mcp/OrchestratorMcpService.ts`:
  - Auto-watch top-level threads launched by an active bot via `t3_thread_launch` and `create_threads`, persisting `thread.bot.watchlist.update` (`action: "watch"`) with a deterministic `commandId` before background preparation or initial run start can emit events to `BotWatchReactor` (and without re-watching after a deliberate unwatch).
  - Automatically schedule completion notifications (`notifyWhenLaunchEnds`) when an active bot launches a thread with an initial message on a linked remote environment (unless `notifyOnCompletion: false` is explicitly passed).
- `apps/server/src/orchestration-v2/botInstructions.ts`:
  - Update `<t3_bot_instructions>` to note that local threads launched with `t3_thread_launch` are automatically added to the waiting list and linked-environment launches with a message automatically notify on completion.
- `apps/web/src/components/BotConfigDialog.tsx` & `apps/web/src/i18n/translations/*.json`:
  - Add an explicit **Project** selector in "Add bot" (defaulting to the active thread's project when applicable) so users can choose the bot's workspace project in `Manual only`, `All projects`, and `Selected projects` modes while preserving `min-w-0` overflow protections.
  - Add plain helper copy under **Scope** explaining what each mode watches and translate the 3 new strings across all 10 non-English web locales.
- `apps/server/src/orchestration-v2/BotWatchReactor.test.ts`, `apps/server/src/orchestration-v2/ThreadLaunchService.test.ts`, & `apps/server/src/mcp/toolkits/project/handlers.test.ts`:
  - Add focused tests covering owned-thread subscribed-wake suppression, explicit co-watching, archived/deleted/ineligible bot non-blocking, pre-preparation bot auto-watch with idempotent retries, and non-bot/ineligible caller non-watching.

## Validation Coverage

- `vp test run apps/server/src/orchestration-v2/BotWatchReactor.test.ts apps/server/src/orchestration-v2/ThreadLaunchService.test.ts apps/server/src/mcp/toolkits/project/handlers.test.ts apps/web/src/reactCompilerCoverage.test.ts` (4 files, 1,723/1,723 tests passed).
- `vp run check` on all 10 touched TypeScript/TSX files (0 errors, 0 warnings).
- `vp run i18n:check` (catalogs match source across web, mobile, desktop).
- Verified visually in the real web app (`T3CODE_HOME="$PWD/.t3" vp run dev` via T3 Browser panel) across `Selected projects`, `All projects`, and `Manual only` modes with a long project title: confirmed zero horizontal overflow, proper default to the active thread's project, and verified creating a `Manual only` bot on a non-first project (`server`) lands in that project with `Manual only` scope.
- Checked `apps/mobile` and `apps/mobile-nitro`: neither client currently has bot creation/configuration UI.
- `codex review --uncommitted` (resolved 3 P2 race/forwarding findings; final pass reported no actionable regressions).
