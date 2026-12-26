# feat(desktop): fast no-change t3code-local startup and supervised restart rollback

## Goal

`t3code-local` should start immediately when nothing changed and recover on its own from a bad build.

## Included Changes

- Home Manager pre-evaluates the dev-shell runtime into `t3code-local`, so launches skip `nix develop`.
- Incremental install, node-pty and build fingerprinting with in-process native helper checks.
- A supervised desktop lifecycle with an in-app Restart control, atomic last-good rollback on startup failure, and t3 triage in the user's terminal on double failure.

## Validation Coverage

- `local-desktop-supervisor.test.mjs`, launch-environment script tests, `DesktopApp.test.ts`, `triage.test.ts`, `nix/tests/home-manager-local.nix`.
