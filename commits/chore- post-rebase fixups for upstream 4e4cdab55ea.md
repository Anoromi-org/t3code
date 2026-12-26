# chore: post-rebase fixups for upstream 4e4cdab55ea

## Goal

Make the fork compile, lint and install cleanly after rebasing onto upstream `4e4cdab55ea`.

## Included Changes

- `packages/sdk` (fork-only): upstream removed the `@t3tools/contracts` barrel, so `src/contracts.ts`
  re-exports the same modules through subpaths, imports use subpaths, the declaration build
  compiles every contracts module and rewrites subpath specifiers, Effect diagnostics comments
  use the `oxlint-disable` form, and the lockfile importer pins upstream's effect/ws patches.
- `DesktopLocalSupervisor`: drops the stale local-build types left beside the DesktopUpdates ones.
- Hyprnav runtime toasts and browser-slot registration use the translated `m` resolver.
- Right-panel side-chat tabs accept projection threads whose `bot` is explicitly `undefined`.
- `DesktopAgentsSection` uses the `>*` form for its details-block border (`no-unscoped-has`).
- `FilePreviewPanel` browser test resolves upstream's lazy `filePath`.
- Lint ignores `packages/sdk/examples/node.ts`, which imports the unbuilt `dist/` bundle.

## Validation Coverage

- `vp run check` clean workspace-wide; `vp run i18n:check` clean; fork test ledger 681/681 kept.
- `packages/sdk` tests and `FilePreviewPanel.browser.test.tsx` pass.
