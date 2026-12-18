# fix(bots): enforce 3-tier hierarchy and t3_thread_launch override in bot instructions

## Goal

Prevent domain-managing bot threads from spawning `delegate_task` or native subagent workers directly under the bot for multi-step work when the user did not explicitly ask for a new thread.

## Included Changes

- `apps/server/src/orchestration-v2/botInstructions.ts`: update `formatBotTurnContext` (`<t3_bot_instructions>`) to establish the strict 3-tier hierarchy (`Bot → Top-level Task Thread → Task Subagents`):
  - State that a bot is an inbox and coordinator only and must never run coding, debugging, review loops, council rounds, or other multi-step work itself or via `delegate_task` / subagents under the bot.
  - Route work, reviews, consultations, or follow-ups for an existing top-level thread via `t3_thread_list` and `t3_thread_send`.
  - Explicitly override the general `<t3_code_instructions>` / T3 Code orchestration rule ("only when the user asks for a new thread"): in a bot thread, `t3_thread_launch` is the default way to start any new task with no owning top-level thread, followed by `t3_bot_watchlist` action `watch` so the task thread owns its full workflow and subagents.
  - Restrict direct `delegate_task` / subagent usage under a bot to trivial, non-iterative one-shot lookups or chores with no owning top-level thread.
- `apps/server/src/orchestration-v2/BotWatchReactor.test.ts`: extend the `formatBotTurnContext` test to assert the 3-tier hierarchy, `t3_thread_launch` override, existing-thread routing, and `delegate_task` limit.

## Validation Coverage

`vp test run apps/server/src/orchestration-v2/BotWatchReactor.test.ts` and `vp run check` on the touched files.
