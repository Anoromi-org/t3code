# refactor(desktop): unify local checkout rebuilds into DesktopUpdates feed

## Goal

Local checkout rebuilds should surface through the normal update UI instead of a separate sidebar control.

## Included Changes

- `DesktopUpdateState` gains an optional `localFeed` plus a `dismissLocalUpdateRollback` IPC; the separate localBuild IPC, preload namespace, atom and `SidebarLocalRebuildControl` are removed.
- `DesktopLocalSupervisor` feeds `DesktopUpdates`, keeping pre-stop builds, atomic last-good rollback and triage fallback, with remote semver updates isolated.
- Up-to-date checks, rebuild/restart, build failures and rollback details appear in `SidebarUpdatePill`, Settings, Connections, the boot error and the native Check for Updates menu.
- All 11 web and desktop locales are translated.

## Validation Coverage

- `DesktopUpdates.test.ts`, `desktopUpdate.logic.test.ts`.
