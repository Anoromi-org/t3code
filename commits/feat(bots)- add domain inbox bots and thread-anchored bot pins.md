# feat(bots): add domain inbox bots and thread-anchored bot pins

## Goal

Let a bot own a domain inbox of watched threads and pin results to specific threads.

## Included Changes

- Server: `BotWatchReactor`, `botInstructions`, MCP thread tools, `Orchestrator`, `ProjectionStore`, `ThreadFind`, `ThreadForkService` and `AgentAwarenessRelay` learn about bots and pins.
- Web: bot config dialog, sidebar layout, command palette actions and ChatView surfaces; mobile-nitro timeline support.
- Thread-anchored pins were later replaced by highlights (see `feat(bots): replace triage queue and bot pins with highlights`).

## Validation Coverage

- `BotWatchReactor.test.ts`, `Orchestrator.control-reads.test.ts`, `ThreadFind.test.ts`, `AgentAwarenessRelay.test.ts`.
