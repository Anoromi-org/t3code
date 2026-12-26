# fix(desktop): prevent second-instance and interrupt exits from triggering rollback or triage

## Goal

A second Electron instance and user SIGINT/SIGTERM exited with code 130, so the local supervisor treated them as startup crashes, rolled back `dist/` and launched t3 triage.

## Included Changes

- `DesktopClerk` annotates the single-instance handoff interrupt with exit code 0.
- `local-desktop-supervisor` treats unsolicited SIGINT/SIGTERM and exit codes 130/143 before readiness as clean interrupts.
- Cross-process artifact locking, stale-lock reclamation and active-supervisor handoff keep concurrent `t3code-local` runs from mutating `dist/` or `last-good/`.

## Validation Coverage

- `DesktopClerk.test.ts`, `scripts/local-desktop-supervisor.test.mjs`.
