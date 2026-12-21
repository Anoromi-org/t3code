# bots fix pending request answering and watch stall surfacing

## Goal

Ensure any model (including Antigravity/Gemini structured tool-call harnesses) can reliably answer
pending `user_input` requests across providers — especially Claude's `AskUserQuestion` — and ensure
a watched thread waiting on user input or approval can never stall silently when a bot finishes its
turn without resolving it or calling `t3_bot_ask_user`.

## Included Changes

- **Claude `AskUserQuestion` normalized question IDs (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`)**:
  Normalize extracted `AskUserQuestion` question IDs to short, identifier-safe keys (`q0`, `q1`, ...)
  instead of embedding the entire raw multi-line question prompt as `question.id`. Map normalized IDs
  back to Claude SDK's original raw question string in `claudeSdkUserInputAnswers` while preserving
  backward compatibility for legacy raw question-text answer keys and the SDK resume-compaction
  dialog.
- **Flat union-free `answerItems` on `t3_pending_request` (`apps/server/src/mcp/toolkits/thread/tools.ts`, `handlers.ts`, `evals/mcp-tool-use/run.ts`)**:
  Add an optional flat `answerItems` array parameter (`{ questionId?, questionIndex?, answer?, answers? }`)
  alongside the existing `answers` map so models that struggle with arbitrary JSON object keys can
  answer by ID or 0-based index without `anyOf` schema unions. Resolve both normalized IDs, quoted
  keys, and unambiguous raw question-text keys into canonical question IDs with duplicate/mismatch
  validation. Updated `apps/server/src/provider/agentContextBudget.json` (`mcpToolListJsonBytes: 69980`).
- **Bounded 1-time bot follow-up wake (`apps/server/src/orchestration-v2/BotWatchReactor.ts`)**:
  When a bot's own run completes while it is idle, has no active/queued run, and has not opened
  `t3_bot_ask_user`, inspect its non-archived, non-deleted watched threads for any pending
  non-`auth_refresh` request created at or before the completed run started. Dispatch at most one
  follow-up wake per `(botThreadId, requestId)` keyed by `request:${requestId}:unresolved-followup`
  (deduplicated in memory, by follow-up message ID, and persistently via Orchestrator command
  receipts) so interrupted or distracted bot wakes get one recovery chance with zero loop risk.
- **Idle-bot sidebar/notification roll-up (`packages/client-runtime/src/state/threadShell.ts`)**:
  Roll up unresolved pending `user_input` and `approval` requests from non-archived watched threads
  onto an idle watching bot (once `!isChildRunLive(bot)` and `!wakeIsPending(bot, createdAt)`) so
  Web sidebar, Mobile, Mobile-Nitro, and desktop/in-app notifications flag the bot as needing
  `Input`/`Approval` instead of appearing idle.
- **Bot UI banner & right-rail warning (`apps/web/src/lib/botWatchers.ts`, `apps/web/src/components/chat/botWatchedPendingRequests.tsx`, `ChatView.tsx`, `ThreadRelationshipsControl.tsx`, `ThreadRelationshipIcon.tsx`, `apps/web/src/i18n/translations/*.json`)**:
  Surface an actionable `ComposerBanner` warning above the bot's composer whenever the bot is idle
  (and not showing its own `t3_bot_ask_user` prompt) while one or more watched threads have a live
  pending request, with **Open thread** and **Ask bot** actions that clear immediately on
  resolution. Highlight pending watched rows in the right rail as `Input needed` / `Approval` in
  warning styling.

## Validation Coverage

- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.test.ts` (`AskUserQuestion` normalized `q0`/`q1` IDs, SDK mapping, and legacy raw-question-text fallback)
- `apps/server/src/mcp/toolkits/thread/handlers.test.ts` & `advertisedJsonSchema.test.ts` (`resolvePendingRequestAnswers` map/array/index/legacy/error cases and flat union-free advertised schema)
- `apps/server/src/provider/AgentContextBudget.test.ts`
- `apps/server/src/orchestration-v2/BotWatchReactor.test.ts` (bounded max-1 follow-up, restart loop prevention, skip when resolved / bot asked user / newer request)
- `packages/client-runtime/src/state/threadShell.test.ts` (idle-bot roll-up, running/wakeIsPending gating, clear on resolve)
- `apps/web/src/components/chat/botWatchedPendingRequests.browser.test.tsx`, `ThreadRelationshipsControl.browser.test.tsx`, `apps/web/src/reactCompilerCoverage.test.ts`
- `vp run check` on all touched files, `vp run i18n:check`, `vp run knip:check`, `codex review --uncommitted`, and live isolated `vp run dev` browser verification (dark/light themes, right rail, `Open thread` navigation, and immediate banner clearance on answer).
