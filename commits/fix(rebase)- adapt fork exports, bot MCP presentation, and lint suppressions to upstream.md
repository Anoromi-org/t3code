# fix(rebase): adapt fork exports, bot MCP presentation, and lint suppressions to upstream

## Goal

Make fork-only modules follow upstream's export, MCP-presentation and lint conventions after an earlier rebase.

## Included Changes

- Hyprnav, Corkdiff, desktop focus and mobile machine-symbol modules switch to upstream export and import forms.
- Bot MCP tool presentation is aligned with upstream tool metadata.
- Lint suppressions are reworded into the reasoned forms upstream requires.

## Validation Coverage

- Hyprnav, learning-contract, `ForkCompatibility` and `migrate-dev-db` tests.
