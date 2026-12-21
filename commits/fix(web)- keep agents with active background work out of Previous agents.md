# fix(web): keep agents with active background work out of Previous agents

## Goal

Prevent the right-rail Lineage / Agents panel (and shared subagent overviews across web, mobile,
and mobile-nitro) from collapsing an active watched thread or subagent under **Previous agents**
when its own turn is idle or completed while completion-holding background work (such as running
subagents, awaited monitors/commands, or `blockedOnThreadWait`) is still active.

## Included Changes

- Client Runtime (`packages/client-runtime/src/state/threadRelationships.ts`,
  `packages/client-runtime/src/state/threadSubagents.ts`):
  - Added shared `resolveThreadShellLiveStatus`, `resolveThreadShellLiveRunStatus`, and
    `isThreadShellArchivedOrSettled` helpers built on `backgroundWorkHoldsCompletion` from
    `@t3tools/shared/orchestrationV2PendingBackgroundWork`.
  - Updated `deriveThreadRelationshipGraph` and `threadRelationshipRowStatus` so child subagents
    and related threads with completion-holding `pendingBackgroundTasks`, pending runtime requests,
    or `blockedOnThreadWait` stay active with `"waiting"` status unless archived or settled.
  - Updated `shellSubagentStatus`, `isSubagentShellActive`, and
    `resolveShellReconciledSubagentTiming` so `deriveThreadSubagentsOverview` (shared by web's
    `ThreadSubagentsPanel`, `apps/mobile`'s `ThreadAgentsSheet`, and `apps/mobile-nitro`'s
    `ThreadAgentsScreen`) keeps subagents with active background work sorted in active state and
    counted in `liveCount`.
- Web (`apps/web/src/components/chat/ThreadRelationshipsControl.tsx`,
  `apps/web/src/components/chat/threadSubagentsPanel.logic.ts`,
  `apps/web/src/components/chat/SideThreadPane.tsx`):
  - Updated `deriveWatchedThreadRow` to use `resolveThreadShellLiveStatus`, keeping watched
    threads with completion-holding `pendingBackgroundTasks` or `blockedOnThreadWait` up front
    with `"Waiting"` status while still collapsing non-holding daemons and archived/settled
    threads under **Previous agents**.
  - Updated workflow status preservation, provider-native parent status resolution, hover-card
    waiting status, `hasActiveFamilySubagents` / `deriveProactiveSubagentsKey` shell input types,
    and `SideThreadPane` fallback status resolution to share the same helper.

## Validation Coverage

- `packages/client-runtime/src/state/threadRelationships.test.ts`: verified
  `resolveThreadShellLiveStatus`, `deriveThreadRelationshipGraph`, and
  `threadRelationshipRowStatus` for holding subagent/awaited tasks, non-holding command/monitor
  tasks, archived/settled exclusions, and `blockedOnThreadWait`.
- `packages/client-runtime/src/state/threadSubagents.test.ts`: verified `isSubagentShellActive`,
  `reconcileProjectedSubagentWithShell`, and `deriveThreadSubagentsOverview` for completed
  subagents with holding vs non-holding background tasks and settled overrides.
- `apps/web/src/components/chat/ThreadRelationshipsControl.browser.test.tsx`: verified watched
  threads and subagents with holding background work or `blockedOnThreadWait` stay up front with
  `Waiting` status, non-holding daemons and settled threads stay under `Previous agents`, and
  cleared work moves cleanly to `Previous agents`.
- `apps/web/src/components/ChatView.logic.test.ts`, `apps/web/src/reactCompilerCoverage.test.ts`
  (1690/1690), `vp run check` on all touched files, `codex review --uncommitted`, and real-app
  browser verification (`test-t3-app` against isolated `$PWD/.t3` dev server).
