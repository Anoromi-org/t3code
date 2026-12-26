# fix: close post-rebase review findings in pop-outs, widgets and SDK types

## Goal

Fix the minor issues the second post-rebase review found.

## Included Changes

- The project actions panel returns focus within its own window, so closing it in a desktop
  pop-out no longer leaves the pop-out without focus.
- The `apps/mobile` Agent Activity home-screen widget shows a bot highlight's text instead of the
  project name, like the Live Activity and the Swift widgets.
- The SDK declaration build rewrites only `@t3tools/contracts/*` module specifiers, leaving
  service keys with that prefix untouched.

## Validation Coverage

- `ProjectActionsPanel.browser.test.tsx`, `packages/sdk` tests, `vp run check` on the touched files.
