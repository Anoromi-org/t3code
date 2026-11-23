# antigravity fixes

## Goal

When a background command Antigravity started dies from a signal (for example `pkill -f`
sending `SIGTERM`), agy 1.5 treats it as cancelled and leaves a low-priority message in its inbox
without waking the model. The turn then sits silent until the quiet limit ends it. T3 Code now
wakes the agent once so it reads the task log and continues.

## Included Changes

- `AntigravityChildWork.readAntigravitySilentBackgroundTools` reads the root session's
  `messages/undelivered/` entries and returns the tool call ids of undelivered
  `MESSAGE_PRIORITY_LOW` messages from that session's tasks. An undelivered `system` message
  means the user or a restart stopped the work, so nothing is returned. Reads are bounded and
  any read failure returns nothing.
- `provider-acp`'s `AcpAdapterV2` gains an optional `silentBackgroundToolWake` flavor hook. It
  tracks outliving tools that failed while the turn was not interrupted. After the deferred
  finalize debounce it asks the hook and, on a match, steers the open run with the hook's
  prompt instead of finalizing. At most three wakes per turn, and each tool call wakes once.
- `AntigravityAdapterV2` wires the hook to the profile directory with a fixed wake prompt.
- `scripts/build-ios-on-mac.sh` builds in `~/.cache/t3code-ios-build/work`: macOS `/tmp` is a
  symlink to `/private/tmp`, and Metro cannot resolve the `/tmp` paths expo-widgets writes.

## Validation Coverage

`AntigravityChildWork.test.ts` (delivered, undelivered, system-stopped, and foreign-session
messages) and the `AntigravityAdapterV2.test.ts` case where a failed background command leaves
an undelivered cancellation and the run completes inside the same turn after one wake prompt.

## Reimplementation Sources

Fork-only; applied on top of the upstream modernization.
