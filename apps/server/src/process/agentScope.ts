// oxlint-disable effecttsgo/node-builtin-import -- unit names and RAM size come from the host.
import * as NodeCrypto from "node:crypto";

import {
  type AgentControlGroups,
  type AgentProcess,
  AgentScope,
  agentScopeCommand,
  type AgentScopeShape,
  type AgentSystemdScope,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderProcesses from "./providerProcesses.ts";
import { type WindowsKillJob, windowsKillJob } from "./windowsJob.ts";

const AGENT_SLICE = "app-t3code-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
const AGENTS_PARENT_SLICE = "app-t3code.slice";
// Low weights yield CPU and disk to the server under contention, where the user manager
// has those controllers: current systemd delegates cpu, rarely io. TasksMax keeps agents
// below logind's 33% per-user task limit, leaving forks for the server.
const AGENTS_PARENT_PROPERTIES = ["CPUWeight=10", "IOWeight=10", "TasksMax=25%"];

export function ownedAgentSlice(stateDir: string): string {
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
  return `app-t3code-agents-${hash}.slice`;
}

/** Child slice of `ownedAgentSlice` for non-shared scopes watched by systemd-oomd. */
export function ownedIsolatedAgentSlice(stateDir: string): string {
  return `${ownedAgentSlice(stateDir).slice(0, -".slice".length)}-isolated.slice`;
}

const GiB = 1024 ** 3;
const HIGH_HEADROOM_BYTES = 6 * GiB;
const MIN_HIGH_RATIO = 0.5;
const MAX_HIGH_RATIO = 0.6;
const MAX_RATIO = 0.68;
const MAX_SWAP_BYTES = 2 * GiB;
const SERVER_TARGET_OOM_SCORE_ADJ = 100;
const UNSUPPORTED_PROPERTY_PATTERN = /unknown assignment|cannot parse assignment/i;

/**
 * Cap agents at 60% MemoryHigh (50% floor on small hosts) and 68% MemoryMax so
 * large hosts keep headroom for the OS, desktop, VMs, and T3 Code. Without swap,
 * MemoryHigh stalls every agent instead of reaching MemoryMax; cap agent swap too.
 */
export function agentSliceMemoryLimits(totalBytes: number, swapTotalBytes: number | undefined) {
  const hasSwap = swapTotalBytes === undefined ? true : swapTotalBytes > 0;
  const high = hasSwap
    ? Math.min(
        Math.max(totalBytes - HIGH_HEADROOM_BYTES, Math.floor(totalBytes * MIN_HIGH_RATIO)),
        Math.floor(totalBytes * MAX_HIGH_RATIO),
      )
    : "infinity";
  const max = Math.floor(totalBytes * MAX_RATIO);
  const swapMax =
    swapTotalBytes === undefined
      ? MAX_SWAP_BYTES
      : swapTotalBytes === 0
        ? 0
        : Math.min(MAX_SWAP_BYTES, Math.floor(swapTotalBytes / 2));
  return { high, max, swapMax };
}

function parseSwapTotalBytes(meminfo: string): number | undefined {
  const match = /^SwapTotal:\s*(\d+)\s*kB$/m.exec(meminfo);
  return match === null ? undefined : Number(match[1]) * 1024;
}

export interface ScopeState {
  readonly loadState: string;
  readonly activeState: string;
  readonly result: string;
  readonly oomPolicy: string;
  readonly oomKills: number | undefined;
  readonly populated: boolean | undefined;
}

/** Pipes can close before systemd records oom-kill; stopping, empty or OOM-counted scopes remain pending. */
function classifyScope(state: ScopeState): "oom-killed" | "gone" | "running" | "stopping" {
  if (state.result === "oom-kill") return "oom-killed";
  if (
    state.loadState !== "loaded" ||
    state.activeState === "inactive" ||
    state.activeState === "failed"
  ) {
    return "gone";
  }
  if (
    state.activeState === "deactivating" ||
    (state.oomKills ?? 0) > 0 ||
    state.populated === false
  ) {
    return "stopping";
  }
  return "running";
}

function parseKeyValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values.set(line.slice(0, index), line.slice(index + 1).trim());
  }
  return values;
}

function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

// systemd's default 90 s stop timeout would outlast our leftover-agent wait.
// Delegation lets rootless containers (Podman, kind) manage their own cgroups.
const SCOPE_OPTIONS = ["--property=TimeoutStopSec=10s", "--property=Delegate=yes"];
const STOPPING_POLL_INTERVAL = "100 millis";
const STOPPING_POLL_ATTEMPTS = 20;
const CLEAR_FAILED_INTERVAL = "1 second";
const CLEAR_FAILED_ATTEMPTS = 120;
const MAX_TRACKED_THREADS = 500;

const unitName = (name: string, suffix: string) =>
  `t3code-${name}-${NodeCrypto.randomUUID().slice(0, 8)}.${suffix}`;

// A job is created only once the agent runs, so a unit that is never held costs nothing.
function makeWindows(): AgentScopeShape {
  const jobs = new Map<string, WindowsKillJob>();
  return {
    ...AgentScope.defaultValue(),
    wrap: ({ command, args, name }) =>
      Effect.sync(() => ({ command, args, unit: unitName(name, "job") })),
    hold: (unit, pid) =>
      Effect.sync(() => {
        if (jobs.has(unit)) return;
        const job = windowsKillJob(pid);
        if (job !== undefined) jobs.set(unit, job);
      }),
    windowsJobPids: (unit) => jobs.get(unit)?.pids() ?? [],
    stop: (unit) =>
      Effect.sync(() => {
        const job = jobs.get(unit);
        jobs.delete(unit);
        job?.stop();
      }),
  };
}

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return makeWindows();
  if (platform === "darwin") {
    const clock = yield* Clock.Clock;
    const roots = new Map<number, AgentProcess>();
    return {
      ...AgentScope.defaultValue(),
      processes: {
        roots,
        register(pid, agent, threadId) {
          const entry = { agent, threadId, registeredAt: clock.currentTimeMillisUnsafe() };
          roots.set(pid, entry);
          return () => {
            if (roots.get(pid) === entry) roots.delete(pid);
          };
        },
      },
    } satisfies AgentScopeShape;
  }
  if (platform !== "linux") return AgentScope.defaultValue();

  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir, agentMemoryHigh, agentMemoryMax } = yield* ServerConfig.ServerConfig;
  const ownedSliceMemoryProperties = [
    `MemoryHigh=${agentMemoryHigh ?? "infinity"}`,
    `MemoryMax=${agentMemoryMax ?? "infinity"}`,
  ];
  const hasPercentOwnedOverride =
    agentMemoryHigh?.endsWith("%") === true || agentMemoryMax?.endsWith("%") === true;
  const providerProcesses = yield* ProviderProcesses.ProviderProcesses;
  const hasOtherLiveOwnerAtStartup = providerProcesses.hasOtherLiveOwner;
  const hasOtherLiveOwnerNow = () =>
    providerProcesses.checkOtherLiveOwner?.() ?? providerProcesses.hasOtherLiveOwner;
  const totalMemoryBytes = yield* HostProcess.TotalMemoryBytes;
  const ownedSlice = ownedAgentSlice(stateDir);
  const isolatedSlice = ownedIsolatedAgentSlice(stateDir);
  const layerScope = yield* Effect.scope;

  // Match `t3code.service` (`OOMScoreAdjust=100`) when spawned from a desktop or
  // shell session (typically 200), without raising a protected score (e.g. -900)
  // or altering a server nested inside an agent scope.
  const lowerServerOomScore = Effect.gen(function* () {
    const cgroup = yield* fileSystem
      .readFileString("/proc/self/cgroup")
      .pipe(Effect.orElseSucceed(() => ""));
    if (cgroup.includes(AGENT_SLICE)) return;
    const raw = yield* fileSystem
      .readFileString("/proc/self/oom_score_adj")
      .pipe(Effect.orElseSucceed(() => ""));
    const current = Number(raw.trim());
    if (!Number.isInteger(current) || current <= SERVER_TARGET_OOM_SCORE_ADJ) return;
    yield* fileSystem
      .writeFileString("/proc/self/oom_score_adj", `${SERVER_TARGET_OOM_SCORE_ADJ}\n`)
      .pipe(Effect.ignore);
  });
  yield* lowerServerOomScore;

  const resolve = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  // systemd-run does not search the caller's cwd, so anchor a relative path to it. Keep ".."
  // as spelled: collapsing it would skip a symlinked parent directory.
  const anchor = (resolved: string) =>
    path.isAbsolute(resolved) ? resolved : `${process.cwd()}${path.sep}${resolved}`;

  // Termux and similar hosts have no /bin/sh, only an `sh` on PATH. Launcher
  // scripts put it in a shebang, which needs an absolute path.
  const shell = (yield* fileSystem.exists("/bin/sh").pipe(Effect.orElseSucceed(() => false)))
    ? "/bin/sh"
    : anchor((yield* resolve("sh", hostEnvironment)) ?? "/bin/sh");

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.option);

  const readCgroupFile = (controlGroup: string, file: string) =>
    fileSystem
      .readFileString(path.join("/sys/fs/cgroup", controlGroup, file))
      .pipe(Effect.orElseSucceed(() => ""));

  // Old agents keep their scopes when the server is killed, and the restarted
  // server resumes their sessions. Stop them first, so two copies of one
  // session never work in the same worktree.
  const stopLeftoverAgents = Effect.fn("agentScope.stopLeftoverAgents")(function* (
    systemctl: string,
  ) {
    if (hasOtherLiveOwnerAtStartup) return;
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      ownedSlice,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return;
    const controlGroup = values.get("ControlGroup") ?? "";
    const events = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    if (parseCgroupCounter(events, "populated") === 0) return;
    yield* Effect.logWarning("Stopping agents left by a previous server", { slice: ownedSlice });
    const stopped = yield* runner
      .run({ command: systemctl, args: ["--user", "stop", ownedSlice], timeout: "30 seconds" })
      .pipe(Effect.option);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        slice: ownedSlice,
        stderr: stopped._tag === "Some" ? stopped.value.stderr.trim() : undefined,
      });
    }
  });

  const systemd = yield* Effect.cached(
    Effect.gen(function* () {
      const runtimeDir = hostEnvironment.XDG_RUNTIME_DIR;
      if (runtimeDir === undefined || runtimeDir.length === 0) {
        yield* Effect.logInfo("Agent scopes are off: XDG_RUNTIME_DIR is not set");
        return undefined;
      }
      const systemdRun = yield* resolve("systemd-run", hostEnvironment);
      const systemctl = yield* resolve("systemctl", hostEnvironment);
      if (systemdRun === null || systemctl === null) {
        yield* Effect.logInfo("Agent scopes are off: systemd-run or systemctl not found");
        return undefined;
      }
      yield* stopLeftoverAgents(systemctl);
      const probe = (options: ReadonlyArray<string>) =>
        run(systemdRun, [
          "--user",
          "--scope",
          "--quiet",
          "--collect",
          `--slice=${AGENT_SLICE}`,
          ...options,
          "--",
          "true",
        ]).pipe(Effect.map((result) => result._tag === "Some" && result.value.code === 0));
      // Scopes take OOMPolicy from systemd 253. Prefer `kill` (sets memory.oom.group=1
      // so multi-process runaways die atomically and systemd-oomd can target delegated
      // scopes), falling back to `stop`, then omitting OOMPolicy on older managers.
      const oomPolicy: "kill" | "stop" | undefined = (yield* probe([
        ...SCOPE_OPTIONS,
        "--property=OOMPolicy=kill",
      ]))
        ? "kill"
        : (yield* probe([...SCOPE_OPTIONS, "--property=OOMPolicy=stop"]))
          ? "stop"
          : undefined;
      if (oomPolicy === undefined && !(yield* probe(SCOPE_OPTIONS))) {
        yield* Effect.logInfo("Agent scopes are off: no systemd user manager");
        return undefined;
      }
      const setProperties = Effect.fn("agentScope.setProperties")(function* (
        slice: string,
        properties: ReadonlyArray<string>,
        options?: { readonly optional?: boolean },
      ) {
        const result = yield* run(systemctl, [
          "--user",
          "set-property",
          "--runtime",
          slice,
          ...properties,
        ]);
        if (result._tag === "Some" && result.value.code === 0) return "ok" as const;
        const stderr = result._tag === "Some" ? result.value.stderr.trim() : undefined;
        if (stderr !== undefined && UNSUPPORTED_PROPERTY_PATTERN.test(stderr)) {
          return "unsupported" as const;
        }
        if (options?.optional !== true) {
          yield* Effect.logWarning("Could not set resource limits on an agents slice", {
            slice,
            properties,
            stderr,
          });
        }
        return "failed" as const;
      });
      // VMs and containers can resize RAM live, so each launch re-checks the total
      // the limits came from. A failed update is retried by the next launch.
      // An unreadable meminfo keeps the throttle, as before swap was checked.
      const readSwapTotalBytes = fileSystem.readFileString("/proc/meminfo").pipe(
        Effect.map(parseSwapTotalBytes),
        Effect.orElseSucceed(() => undefined),
      );
      let appliedMemory: { readonly total: number; readonly hasSwap: boolean } | undefined;
      let appliedSwapTotal: number | undefined;
      let swapMaxApplied = false;
      let swapMaxSupported = true;
      let ownedSliceMemoryApplied = false;
      let appliedOwnedMemoryTotal: number | undefined;
      const isolatedManagedOom: { status: "pending" | "ok" | "unsupported" } = {
        status: "pending",
      };
      const memoryLimitsLock = yield* Semaphore.make(1);
      const applyMemoryLimits = memoryLimitsLock.withPermits(1)(
        Effect.gen(function* () {
          const total = totalMemoryBytes();
          const swapTotal = yield* readSwapTotalBytes;
          const hasSwap = swapTotal === undefined ? true : swapTotal > 0;
          const limits = agentSliceMemoryLimits(total, swapTotal);
          const memoryChanged =
            appliedMemory === undefined ||
            total !== appliedMemory.total ||
            hasSwap !== appliedMemory.hasSwap;
          if (memoryChanged) {
            const memoryStatus = yield* setProperties(AGENT_SLICE, [
              `MemoryHigh=${limits.high}`,
              `MemoryMax=${limits.max}`,
            ]);
            if (memoryStatus !== "ok") return;
            if (appliedMemory !== undefined) {
              yield* Effect.logInfo("Agent memory limits follow a memory change", {
                slice: AGENT_SLICE,
                previousTotal: appliedMemory.total,
                total,
                ...limits,
              });
            }
            appliedMemory = { total, hasSwap };
          }
          // Applied separately so hosts lacking swap accounting still enforce MemoryHigh/Max,
          // while transient failures are retried on the next launch.
          if (swapMaxSupported && (!swapMaxApplied || swapTotal !== appliedSwapTotal)) {
            const swapStatus = yield* setProperties(
              AGENT_SLICE,
              [`MemorySwapMax=${limits.swapMax}`],
              { optional: true },
            );
            if (swapStatus === "ok") {
              appliedSwapTotal = swapTotal;
              swapMaxApplied = true;
            } else if (swapStatus === "unsupported") {
              swapMaxSupported = false;
            }
          }
          // Re-check exclusive ownership before any deferred write to ownedSlice so a
          // later sibling server sharing this stateDir is never clobbered; also reapply
          // percentage overrides after a live RAM resize since systemd resolves them at set time.
          const ownedMemoryNeedsUpdate =
            !ownedSliceMemoryApplied ||
            (hasPercentOwnedOverride && total !== appliedOwnedMemoryTotal);
          if (ownedMemoryNeedsUpdate && !hasOtherLiveOwnerNow()) {
            const ownedStatus = yield* setProperties(ownedSlice, ownedSliceMemoryProperties);
            if (ownedStatus === "ok") {
              ownedSliceMemoryApplied = true;
              appliedOwnedMemoryTotal = total;
            }
          }
          // isolatedSlice holds only non-shared agent scopes, so ManagedOOMMemoryPressure=kill
          // lets systemd-oomd kill the offending thread scope without ever touching shared
          // Codex/OpenCode scopes (which live directly in ownedSlice).
          if (isolatedManagedOom.status === "pending") {
            const oomdStatus = yield* setProperties(
              isolatedSlice,
              ["ManagedOOMMemoryPressure=kill"],
              { optional: true },
            );
            if (oomdStatus !== "failed") isolatedManagedOom.status = oomdStatus;
          }
        }),
      );
      yield* applyMemoryLimits;
      yield* setProperties(AGENTS_PARENT_SLICE, AGENTS_PARENT_PROPERTIES);
      yield* Effect.logInfo("Agent scopes are on", {
        slice: AGENT_SLICE,
        ...agentSliceMemoryLimits(totalMemoryBytes(), yield* readSwapTotalBytes),
        oomPolicy: oomPolicy ?? false,
        managedOom: isolatedManagedOom.status === "ok",
      });
      return {
        systemdRun,
        systemctl,
        runtimeDir,
        oomPolicy,
        applyMemoryLimits,
      };
    }),
  );

  // Layer acquisition is the startup barrier: recovery must not terminalize or
  // continue old runs while a previous server's providers can still execute.
  yield* systemd;

  // `shared` scopes serve other threads too: tracked only for OOM diagnosis on old systemd.
  const scopeByThread = new Map<string, { unit: string; oomKilled: boolean; shared: boolean }>();

  const readScope = Effect.fn("agentScope.readScope")(function* (systemctl: string, unit: string) {
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      unit,
      "--property=LoadState,ActiveState,Result,OOMPolicy,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const values = parseKeyValues(shown.value.stdout);
    const controlGroup = values.get("ControlGroup") ?? "";
    const memoryEvents = controlGroup ? yield* readCgroupFile(controlGroup, "memory.events") : "";
    const cgroupEvents = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    const populated = parseCgroupCounter(cgroupEvents, "populated");
    return {
      loadState: values.get("LoadState") ?? "",
      activeState: values.get("ActiveState") ?? "",
      result: values.get("Result") ?? "",
      oomPolicy: values.get("OOMPolicy") ?? "",
      oomKills: parseCgroupCounter(memoryEvents, "oom_kill"),
      populated: populated === undefined ? undefined : populated === 1,
    } satisfies ScopeState;
  });

  const clearFailed = Effect.fn("agentScope.clearFailed")(function* (
    systemctl: string,
    unit: string,
  ) {
    for (let attempt = 0; attempt < CLEAR_FAILED_ATTEMPTS; attempt++) {
      const state = yield* readScope(systemctl, unit);
      if (state === undefined) return;
      if (state.activeState === "failed") {
        yield* run(systemctl, ["--user", "reset-failed", unit]);
        return;
      }
      if (state.activeState !== "deactivating") return;
      yield* Effect.sleep(CLEAR_FAILED_INTERVAL);
    }
  });

  const forget = (systemctl: string, unit: string) =>
    clearFailed(systemctl, unit).pipe(Effect.forkIn(layerScope), Effect.asVoid);

  const evictOldest = Effect.fn("agentScope.evictOldest")(function* (systemctl: string) {
    const oldest = scopeByThread.entries().next();
    if (oldest.done === true) return;
    const [threadId, tracked] = oldest.value;
    const state = yield* readScope(systemctl, tracked.unit);
    if (scopeByThread.get(threadId) !== tracked) return;
    scopeByThread.delete(threadId);
    const status = state === undefined ? "running" : classifyScope(state);
    if (status === "running" || status === "stopping") {
      scopeByThread.set(threadId, tracked);
      return;
    }
    yield* forget(systemctl, tracked.unit);
  });

  const track = Effect.fn("agentScope.track")(function* (
    systemctl: string,
    threadId: string,
    unit: string | undefined,
    shared = false,
  ) {
    const previous = scopeByThread.get(threadId);
    scopeByThread.delete(threadId);
    if (unit !== undefined) scopeByThread.set(threadId, { unit, oomKilled: false, shared });
    if (previous !== undefined) yield* forget(systemctl, previous.unit);
    if (scopeByThread.size > MAX_TRACKED_THREADS) yield* evictOldest(systemctl);
  });

  const oomKilled: AgentScopeShape["oomKilled"] = Effect.fn("agentScope.oomKilled")(
    function* (threadId) {
      const tracked = scopeByThread.get(threadId);
      if (tracked === undefined) return false;
      if (tracked.oomKilled) return true;
      const scope = yield* systemd;
      if (scope === undefined) return false;
      for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
        const state = yield* readScope(scope.systemctl, tracked.unit);
        if (state === undefined) return false;
        const status = classifyScope(state);
        if (status === "running") return false;
        if (status === "stopping") {
          yield* Effect.sleep(STOPPING_POLL_INTERVAL);
          continue;
        }
        yield* forget(scope.systemctl, tracked.unit);
        if (status === "gone") return false;
        yield* Effect.logWarning("Agent scope was killed: out of memory", {
          threadId,
          unit: tracked.unit,
        });
        tracked.oomKilled = true;
        return true;
      }
      return false;
    },
  );

  const stop = Effect.fn("AgentScope.stop")(function* (unit: string) {
    if (!unit.startsWith("t3code-") || !unit.endsWith(".scope")) return;
    const scope = yield* systemd;
    if (scope === undefined) return;
    const state = yield* readScope(scope.systemctl, unit);
    if (
      state === undefined ||
      state.loadState !== "loaded" ||
      state.activeState !== "active" ||
      state.result === "oom-kill" ||
      state.populated === false
    )
      return;
    // The kernel counts OOM kills before signaling the victim. Let OOMPolicy
    // record the result before a manual stop can overwrite it; an unreadable
    // counter cannot rule out that race. Older managers need us to stop it, and
    // a continuing shared scope records no OOM result: a tool's past kill stays counted.
    if (
      scope.oomPolicy !== undefined &&
      state.oomPolicy !== "continue" &&
      (state.oomKills === undefined || state.oomKills > 0)
    )
      return;
    const stopped = yield* run(scope.systemctl, ["--user", "stop", "--no-block", unit]);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop an exited agent's scope", {
        unit,
        exitCode: stopped._tag === "Some" ? stopped.value.code : undefined,
      });
    }
  });

  const kill: AgentScopeShape["kill"] = Effect.fn("AgentScope.kill")(function* (threadId) {
    const tracked = scopeByThread.get(threadId);
    if (tracked === undefined || tracked.shared) return false;
    const scope = yield* systemd;
    if (scope === undefined) return false;
    const shown = yield* run(scope.systemctl, [
      "--user",
      "show",
      tracked.unit,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return false;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return false;
    const controlGroup = values.get("ControlGroup") ?? "";
    // cgroup.kill (Linux 5.14+) kills the whole tree at once; systemd's kill is the fallback.
    const killedByCgroup =
      controlGroup.length > 0 &&
      (yield* fileSystem
        .writeFileString(path.join("/sys/fs/cgroup", controlGroup, "cgroup.kill"), "1")
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
    if (killedByCgroup) return true;
    const killed = yield* run(scope.systemctl, [
      "--user",
      "kill",
      "--signal=SIGKILL",
      tracked.unit,
    ]);
    return killed._tag === "Some" && killed.value.code === 0;
  });

  let sliceControlGroup: string | undefined;
  const controlGroups: AgentScopeShape["controlGroups"] = Effect.gen(function* () {
    const scope = yield* systemd;
    if (scope === undefined) return undefined;
    if (sliceControlGroup === undefined) {
      const shown = yield* run(scope.systemctl, [
        "--user",
        "show",
        AGENT_SLICE,
        "--property=ControlGroup",
      ]);
      const controlGroup =
        shown._tag === "Some" ? parseKeyValues(shown.value.stdout).get("ControlGroup") : undefined;
      // Empty until the first agent starts the slice.
      if (controlGroup === undefined || controlGroup.length === 0) return undefined;
      sliceControlGroup = controlGroup;
    }
    const ownedControlGroup = path.join(sliceControlGroup, ownedSlice);
    const isolatedControlGroup = path.join(ownedControlGroup, isolatedSlice);
    const readScopesIn = (controlGroup: string) =>
      fileSystem.readDirectory(path.join("/sys/fs/cgroup", controlGroup)).pipe(
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
        Effect.map((entries) => entries.map((unit) => ({ controlGroup, unit }))),
      );
    const entries = [
      ...(yield* readScopesIn(ownedControlGroup)),
      ...(yield* readScopesIn(isolatedControlGroup)),
    ];
    const threadByUnit = new Map(
      [...scopeByThread].flatMap(([threadId, tracked]) =>
        tracked.shared ? [] : [[tracked.unit, threadId] as const],
      ),
    );
    return {
      slice: sliceControlGroup,
      scopes: entries.flatMap(({ controlGroup, unit }) => {
        const agent = /^t3code-(.+)-[0-9a-f]{8}\.scope$/.exec(unit)?.[1];
        return agent === undefined
          ? []
          : [{ path: path.join(controlGroup, unit), threadId: threadByUnit.get(unit), agent }];
      }),
    } satisfies AgentControlGroups;
  });

  const clear: AgentScopeShape["clear"] = Effect.fn("agentScope.clear")(function* (threadId) {
    if (!scopeByThread.has(threadId)) return;
    const scope = yield* systemd;
    if (scope !== undefined) yield* track(scope.systemctl, threadId, undefined);
  });

  return {
    wrap: Effect.fn("AgentScope.wrap")(function* ({
      command,
      args,
      name,
      threadId,
      env,
      survivesRestart,
      shared,
    }) {
      const resolved = yield* resolve(command, env ?? hostEnvironment);
      if (resolved === null) return { command, args };
      const scope = yield* systemd;
      if (scope === undefined) return agentScopeCommand({ command: resolved, args, shell });
      yield* scope.applyMemoryLimits;
      const unit = unitName(name, "scope");
      // A continuing shared scope cannot attribute a tool's OOM to one thread.
      // Clear the launch thread's previous scope instead.
      const continuing = shared === true && scope.oomPolicy !== undefined;
      const owned = threadId !== undefined && !continuing;
      if (threadId !== undefined)
        yield* track(scope.systemctl, threadId, owned ? unit : undefined, shared === true);
      // Non-shared agents run under isolatedSlice (watched by systemd-oomd); shared
      // providers stay directly in ownedSlice (still reaped on restart, never group-killed
      // by pressure events); restart-surviving units run directly in AGENT_SLICE.
      const systemdScope: AgentSystemdScope = {
        systemdRun: scope.systemdRun,
        runtimeDir: scope.runtimeDir,
        slice:
          survivesRestart === true ? AGENT_SLICE : shared === true ? ownedSlice : isolatedSlice,
        unit,
        // Without an owning thread nothing reads the result, so let systemd
        // unload the unit even when it fails.
        options: [
          ...SCOPE_OPTIONS,
          ...(scope.oomPolicy !== undefined
            ? [`--property=OOMPolicy=${continuing ? "continue" : scope.oomPolicy}`]
            : []),
          ...(owned ? [] : ["--collect"]),
        ],
      };
      return {
        ...agentScopeCommand({ command: anchor(resolved), args, scope: systemdScope, shell }),
        unit,
      };
    }),
    oomKilled,
    stop,
    hold: () => Effect.void,
    kill,
    controlGroups,
    clear,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(ProviderProcesses.layer),
);
