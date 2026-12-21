# feat(scheduled-tasks): add opt-in same-day catch-up for fixed-time schedules

## Goal

Allow fixed-time scheduled tasks to opt in to a same-day catch-up run on startup when the host was
asleep or offline past that day's scheduled time, without double-firing tasks that already ran or
affecting interval schedules.

## Included Changes

- Contracts (`packages/contracts/src/scheduledTask.ts`, `orchestratorMcp.ts`):
  - Added optional `catchUp?: boolean` to fixed-time scheduled task specifications and MCP schemas.
- Server (`apps/server/src/scheduledTasks/Schedule.ts`, `ScheduledTaskService.ts`):
  - Added same-day missed-slot resolution respecting local timezones, DST transitions, and weekday
    filters without re-running slots that already started.
  - Preserved stored `catchUp` when omitted by older clients while honoring explicit `false`.
- Web & Mobile (`apps/web`, `apps/mobile`, `apps/mobile-nitro`):
  - Added the opt-in catch-up toggle for fixed-time schedules across web, React Native mobile, and
    mobile-nitro settings UIs with translations and form dirty-state tracking.

## Validation Coverage

- `packages/contracts/src/scheduledTask.test.ts`
- `apps/server/src/scheduledTasks/Schedule.test.ts` and `ScheduledTaskService.schedule.test.ts`
- `apps/web/src/components/settings/scheduledTasksSettings.logic.test.ts`
- `apps/mobile/src/features/settings/scheduledTaskDraft.test.ts`
- `apps/mobile-nitro/src/features/settings/scheduledTaskForm.test.ts`
