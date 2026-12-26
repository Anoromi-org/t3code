# fix(desktop): improve Ctrl+Tab recent thread switcher navigation

## Goal

Ctrl+Tab should cycle recent threads predictably, including from preview windows.

## Included Changes

- `DesktopThreadSwitcher` and the preview `Manager` forward switcher keys; web `RecentThreadSwitcher` logic handles ordering and selection.

## Validation Coverage

- `DesktopThreadSwitcher.test.ts`, preview `Manager.test.ts`, `recentThreadSwitcher.logic.test.ts`.
