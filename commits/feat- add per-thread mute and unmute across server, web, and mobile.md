# feat: add per-thread mute and unmute across server, web, and mobile

## Goal

Allow users and agents to mute and unmute individual threads across every surface so muted threads
silence OS notifications, sounds, mobile awareness push alerts, screen-reader announcements, and
sidebar attention noise while remaining clearly indicated and one-click reversible.

## Included Changes

- Contracts & Shared (`packages/contracts/`, `packages/shared/src/agentAwareness.ts`):
  - Added optional `muted` on thread metadata/shells, mute capability flag, and MCP thread mute
    support; excluded muted threads from awareness alerts.
- Server (`apps/server/src/orchestration-v2/`, `apps/server/src/relay/`, `apps/server/src/mcp/`):
  - Persisted `muted` on `thread.metadata.update` (without bumping `updatedAt` on mute-only writes,
    resetting `muted` on forks) and suppressed muted threads in `AgentAwarenessRelay`.
- Client Runtime, Web & Mobile (`packages/client-runtime/`, `apps/web/`, `apps/mobile/`,
  `apps/mobile-nitro/`):
  - Added mute/unmute actions in thread menus, sidebar rows, command palette, and ChatView banner
    across web, React Native mobile, and mobile-nitro, with full i18n catalogs.

## Validation Coverage

- `packages/contracts/src/orchestrationV2ShellWire.test.ts`
- `packages/shared/src/agentAwareness.test.ts`
- `apps/server/src/relay/AgentAwarenessRelay.test.ts` and `Orchestrator.control-reads.test.ts`
- `apps/web/src/components/threadActionMenu.logic.test.ts` and `useThreadActionMenu.test.ts`
