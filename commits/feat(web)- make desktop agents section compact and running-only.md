# feat(web): make desktop agents section compact and running-only

## Goal

The desktop agents section took too much room and listed idle agents.

## Included Changes

- `DesktopAgentsSection` shows only running agents in a compact layout; `desktopAgentsStore` and `ThreadDetailsCard` support it; locales are updated.

## Validation Coverage

- No dedicated tests; checked through `vp run check`.
