# fix(server): detect locked Linux keyring in CodexAdapter and GitHubCredentials

## Goal

Detect a locked Linux Secret Service keyring (`org.freedesktop.secrets`) quickly and surface actionable remediation messages instead of burning 2 minutes on generic `CodexAdapter` request timeouts or showing misleading _"The server may be overloaded; try again"_ errors when `gh` credential lookup hangs on a locked keyring.

## Included Changes

- `packages/shared/src/linuxSecretService.ts` & `packages/shared/package.json`:
  - Add bounded, read-only `probeLinuxKeyringLockState()` returning `"locked" | "unlocked" | "unavailable"` without prompting, unlocking, or auto-starting `org.freedesktop.secrets`.
  - Immediately no-op off Linux or when no D-Bus session bus (`DBUS_SESSION_BUS_ADDRESS`, `$XDG_RUNTIME_DIR/bus`, `/run/user/<uid>/bus`, or `dbus-session`) is reachable; bound both session-bus discovery and `busctl --user --auto-start=no call ... org.freedesktop.DBus.Properties Get ss org.freedesktop.Secret.Collection Locked` (falling back from `aliases/default` to `collection/login`) within a 750ms timeout and bounded `forceKillAfter` subprocess cleanup.
- `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`:
  - Inspect `config/read` (`mcp_oauth_credentials_store` and effective OAuth-capable HTTP MCP servers, excluding `file`/`ephemeral` stores, stdio servers, `bearer_token_env_var`, `http_headers`/`env_http_headers` Authorization headers, disabled servers, and T3-overridden servers) before arming keyring stall detection.
  - On `thread/start` and `thread/resume` (including centralized `resumeNativeThread` callers), probe the Linux keyring after a 12-second stall while keeping the request alive; fail fast with an actionable `CodexAppServerUnresponsiveError` mentioning `org.freedesktop.secrets` and `mcp_oauth_credentials_store = "file"` in `~/.codex/config.toml` only when confirmed `"locked"`, preserving the full 2-minute deadline when `"unlocked"` or `"unavailable"` and protecting active/pending turns and concurrent thread loads before retiring a shared app-server.
- `packages/source-control-github/src/server/GitHubCredentials.ts`:
  - Probe the Linux keyring via `SourceControlHost.process.run` when `gh auth token` times out, replacing the generic overload message on `GitHubCliTimeoutError` with an actionable locked-keyring diagnostic recommending unlocking the keyring, setting `GH_TOKEN` (or `GH_ENTERPRISE_TOKEN` with `GH_HOST` for self-hosted GitHub Enterprise), or saving a token in Settings.
- `packages/shared/src/linuxSecretService.test.ts`, `apps/server/src/orchestration-v2/Adapters/CodexAdapter.test.ts`, & `packages/source-control-github/src/server/GitHubCredentials.test.ts`:
  - Add unit tests covering the Linux Secret Service probe (`"locked"`, `"unlocked"`, `"unavailable"`, `collection/login` fallback, timeout on hung command/filesystem, non-Linux no-op), `CodexAdapter` fast-fail and exemption cases, and `GitHubCredentials` timeout diagnostics for `github.com`, enterprise hosts, unlocked/unavailable keyrings, and non-Linux hosts.

## Validation Coverage

`vp test run packages/shared/src/linuxSecretService.test.ts packages/source-control-github/src/server/GitHubCredentials.test.ts packages/source-control-github/src/server/gitHubCliProcess.test.ts packages/provider-core/src/server/failure.test.ts`, `vp test run apps/server/src/orchestration-v2/Adapters/CodexAdapter.test.ts -t "never answers|locked-keyring|Linux keyring|unlocked keyring|unarchives|closing"`, `vp run check` on all touched source/test files, `vp run knip:check`, and `codex review --uncommitted`.
