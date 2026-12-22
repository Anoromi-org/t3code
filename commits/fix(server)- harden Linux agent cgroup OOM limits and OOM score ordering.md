# fix(server): harden Linux agent cgroup OOM limits and OOM score ordering

## Goal

Prevent runaway Linux agent workloads from exhausting host RAM/swap on large-memory machines before `app-t3code-agents.slice` limits fire, ensure `systemd-oomd` and kernel cgroup OOM kills terminate only the offending single-thread agent scope cleanly (without killing shared Codex/OpenCode scopes), and fix `oom_score_adj` ordering between the T3 server, Electron UI renderers, and spawned agents.

## Included Changes

- `apps/server/src/process/agentScope.ts`:
  - Replace the fixed 6 GiB / 4 GiB headroom ceiling in `agentSliceMemoryLimits` with proportional caps (`MemoryHigh` capped at 60% with a 50% small-host floor and `"infinity"` when swap is disabled; `MemoryMax` capped at 68% of total RAM) so large-RAM hosts preserve realistic headroom for the OS, desktop, VMs, and T3 Code.
  - Bound `MemorySwapMax` on `app-t3code-agents.slice` (`min(2 GiB, floor(swapTotal / 2))`, `0` when swap is disabled) as a separate optional `systemctl --user set-property --runtime` call that retries transient failures while stopping on unsupported-property errors.
  - Place non-shared agent scopes in a dedicated child slice `ownedIsolatedAgentSlice(stateDir)` (`app-t3code-agents-<hash>-isolated.slice`) under `ownedSlice` (`app-t3code-agents-<hash>.slice`) and enable `ManagedOOMMemoryPressure=kill` on that child slice (optional best-effort with retry on transient failure). Shared Codex/OpenCode scopes remain directly in `ownedSlice` (structurally outside the pressure-monitored subtree while still reaped on restart and enumerated by `controlGroups`).
  - Probe `OOMPolicy=kill` first on non-shared agent scopes (setting `memory.oom.group=1` so multi-process runaways die atomically and delegated scopes remain `systemd-oomd` candidates), falling back to `OOMPolicy=stop` and then omitting `OOMPolicy=` on systemd < 253 while keeping `OOMPolicy=continue` for shared scopes.
  - Lower the server process's own `/proc/self/oom_score_adj` from `> 100` to `100` on Linux startup when not running inside `app-t3code-agents.slice` (matching `t3code.service` without raising lower protected scores such as `-900` from `t3 service protect`).
  - Apply optional per-instance `ServerConfig` memory overrides (`T3CODE_AGENT_MEMORY_HIGH`, `T3CODE_AGENT_MEMORY_MAX`) to `ownedSlice` only when exclusively owned (re-checking `ProviderProcesses.checkOtherLiveOwner` live), reset absent overrides to `infinity`, retry transient failures, and reapply percentage overrides after live RAM changes.
- `apps/server/src/process/providerProcesses.ts`:
  - Expose fail-closed `checkOtherLiveOwner()` on `ProviderProcesses` so deferred `ownedSlice` updates never clobber another live owner sharing the same `stateDir`.
- `packages/shared/src/AgentScope.ts` & `apps/server/src/cloud/bootService.ts`:
  - Raise `AGENT_OOM_SCORE_ADJ` from `300` to `400` so agents and their direct children die before Chromium/Electron renderers (`300`) and desktop services (`200`) while staying close enough to `200` that detached `systemd-run --user` jobs using >20% of RAM still die first.
- `apps/server/src/config.ts` & `apps/server/src/cli/config.ts`:
  - Add optional range-validated `T3CODE_AGENT_MEMORY_HIGH` and `T3CODE_AGENT_MEMORY_MAX` overrides on `ServerConfig` (`infinity`, decimal permyriad percentages in `(0%, 100%]` with at most 2 decimal places and no leading zeros, or positive decimal byte sizes strictly below `u64` max).
- `apps/server/src/process/agentScope.test.ts` & `apps/server/src/cli/config.test.ts`:
  - Cover small vs. large RAM hosts, swap vs. no-swap, live resize and transient `MemorySwapMax` retries, `ownedIsolatedAgentSlice` pressure monitoring and `controlGroups` enumeration, `OOMPolicy=kill`/`stop`/absent and `ManagedOOMMemoryPressure`/`MemorySwapMax` fallbacks, per-instance `ownedSlice` overrides and live ownership guards, strict systemd range validation, and server `oom_score_adj` lowering.

## Validation Coverage

`vp test run apps/server/src/process/agentScope.test.ts apps/server/src/process/providerProcesses.test.ts packages/shared/src/AgentScope.test.ts apps/server/src/cli/config.test.ts apps/server/src/cloud/bootService.test.ts`, `vp run check` on all touched files, `vp run knip:check`, and `codex review --uncommitted`.
