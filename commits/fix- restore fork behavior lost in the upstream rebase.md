# fix: restore fork behavior lost in the upstream rebase

## Goal

Undo places where the rebase onto upstream `4e4cdab55ea` silently swapped fork behavior for
upstream's, and close small gaps the post-rebase review found.

## Included Changes

- Agent cgroup scopes: only shared providers use `OOMPolicy=continue` again; a thread's own scope
  keeps the fork's probed `kill` (falling back to `stop`), so multi-process runaways die together.
- Side-thread pane: bot-watched threads no longer fall back to the `subagent` kind and title.
- Contracts expose `./threadTags` again so the fork SDK keeps exporting `ThreadTag` and
  `StoredThreadTags`; the ACP adapter drops a field upstream deleted.
- Mod+P project actions listen on the owning window, so desktop pop-out windows get their own panel.
- `apps/mobile` strips bot highlight markers from assistant text, matching web and mobile-nitro.
- Startup telemetry counts fork-only migrations as a migration.
- Commit notes for fork commits that never had one.

## Validation Coverage

- `agentScope.test.ts`, `ProjectActionsPanel.browser.test.tsx`, persistence tests, mobile thread
  feed tests, `packages/sdk` and `provider-acp` suites, `scripts/repo-config.test.ts`.
