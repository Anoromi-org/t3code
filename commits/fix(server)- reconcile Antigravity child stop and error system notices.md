# fix(server): reconcile Antigravity child stop and error system notices

## Goal

Antigravity child work that stopped or errored left stale or duplicate system notices.

## Included Changes

- `AntigravityChildWork` reconciles child stop and error notices into one final state.

## Validation Coverage

- `AntigravityChildWork.test.ts`.
