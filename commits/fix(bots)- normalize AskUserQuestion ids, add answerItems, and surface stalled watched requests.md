# fix(bots): normalize AskUserQuestion ids, add answerItems, and surface stalled watched requests

## Goal

Bots answering a watched thread's AskUserQuestion need stable ids and structured answers, and the user needs to see when a watched request stalls.

## Included Changes

- MCP thread tools normalize AskUserQuestion ids and accept `answerItems`.
- `ClaudeAdapter` resolves pending request answers from `answerItems`.
- `BotWatchReactor` surfaces stalled watched requests; web shows them through `botWatchedPendingRequests` and the thread relationship controls.
- `threadShell` exposes the watched-request state to clients.

## Validation Coverage

- MCP thread handler tests, `ClaudeAdapter.test.ts`, `BotWatchReactor.test.ts`, `botWatchedPendingRequests.browser.test.tsx`, `threadShell.test.ts`.
