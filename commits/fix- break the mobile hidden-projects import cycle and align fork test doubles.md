# fix: break the mobile hidden-projects import cycle and align fork test doubles

## Goal

Clear the full-suite failures the rebase surfaced that come from fork code, not the host.

## Included Changes

- `apps/mobile`: `HomeListFilterMenuProject` now lives in `hidden-projects.ts` (re-exported from
  `home-list-filter-menu.ts`), so the two modules no longer import each other; the dependency-graph
  test found the cycle under both iOS and Android resolution.
- `Sidebar.browser.test.tsx`: the `commandPaletteBus` mock again provides `isCommandPaletteOpen`,
  which `commandSurface.ts` calls; without it every sidebar shortcut threw and thread traversal
  never ran.
- `IssuesPage.browser.test.tsx`: the copy-link shortcut uses the fork binding
  (`mod+alt+shift+c`; `mod+shift+c` stops the thread).
- `agentContextBudget.json`: MCP tool list budget set to the measured 69,443 bytes (fork tools add
  4,096 bytes over upstream; down from the previous fork budget now that bot-pin tools are gone).

## Validation Coverage

- `apps/mobile/src/dependency-graph.test.ts`, `hidden-projects.test.ts`,
  `Sidebar.browser.test.tsx`, `IssuesPage.browser.test.tsx` and `AgentContextBudget.test.ts` pass.
