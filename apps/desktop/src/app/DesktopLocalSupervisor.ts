// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Local Unix socket IPC with the outer t3code-local supervisor process.
import * as NodeNet from "node:net";
import * as NodeTimers from "node:timers";

import type {
  DesktopLocalBuildRestartResult,
  DesktopLocalBuildState,
} from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import type { DesktopUpdateLocalPhase, DesktopUpdateLocalRollback } from "@t3tools/contracts/ipc";

export const LOCAL_RESTART_EXIT_CODE = 76;
export const LOCAL_STARTUP_FAILURE_EXIT_CODE = 77;
const CHECK_CHANGES_INTERVAL = Duration.seconds(8);
const SHORT_IPC_TIMEOUT_MS = 5_000;
const REBUILD_IPC_TIMEOUT_MS = 10 * 60_000;

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-local-supervisor",
);

export interface LocalSupervisorState {
  readonly supervised: boolean;
  readonly phase: DesktopUpdateLocalPhase;
  readonly runningFingerprint: string | null;
  readonly currentFingerprint: string | null;
  readonly errorMessage: string | null;
  readonly errorLogPath: string | null;
  readonly rollback: DesktopUpdateLocalRollback | null;
}

export interface LocalSupervisorCheckResult {
  readonly checked: boolean;
  readonly state: LocalSupervisorState;
}

export interface LocalSupervisorRestartResult {
  readonly accepted: boolean;
  readonly failed: boolean;
  readonly state: LocalSupervisorState;
}

export const DISABLED_LOCAL_SUPERVISOR_STATE: LocalSupervisorState = {
  supervised: false,
  phase: "up-to-date",
  runningFingerprint: null,
  currentFingerprint: null,
  errorMessage: null,
  errorLogPath: null,
  rollback: null,
};

interface SupervisorReply {
  readonly ok?: boolean;
  readonly changed?: boolean;
  readonly runningFingerprint?: string;
  readonly currentFingerprint?: string;
  readonly action?: string;
  readonly error?: string;
  readonly logPath?: string;
}

function sendSupervisorMessage(
  socketPath: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<SupervisorReply | null> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const socket = NodeNet.createConnection({ path: socketPath });
    const finish = (value: SupervisorReply | null) => {
      if (settled) return;
      settled = true;
      NodeTimers.clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = NodeTimers.setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();

    socket.setEncoding("utf8");
    socket.once("error", () => finish(null));
    socket.once("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      try {
        finish(JSON.parse(line) as SupervisorReply);
      } catch {
        finish(null);
      }
    });
    socket.once("end", () => finish(null));
  });
}

export class DesktopLocalSupervisor extends Context.Service<
  DesktopLocalSupervisor,
  {
    readonly isSupervised: boolean;
    readonly getState: Effect.Effect<LocalSupervisorState>;
    readonly subscribe: Effect.Effect<
      {
        readonly latest: LocalSupervisorState;
        readonly changes: Stream.Stream<LocalSupervisorState>;
      },
      never,
      Scope.Scope
    >;
    readonly checkForChanges: Effect.Effect<LocalSupervisorCheckResult>;
    readonly restartAndApply: Effect.Effect<LocalSupervisorRestartResult>;
    readonly dismissRollback: Effect.Effect<LocalSupervisorState>;
    readonly markBootstrapComplete: (options?: {
      readonly backendRequired?: boolean;
    }) => Effect.Effect<void>;
    readonly notifyStartupFailure: (reason: string, output?: string) => Effect.Effect<void>;
    readonly listen: Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/app/DesktopLocalSupervisor") {}

export const layerDisabled = Layer.succeed(DesktopLocalSupervisor, {
  isSupervised: false,
  getState: Effect.succeed(DISABLED_LOCAL_SUPERVISOR_STATE),
  subscribe: Effect.succeed({
    latest: DISABLED_LOCAL_SUPERVISOR_STATE,
    changes: Stream.empty,
  }),
  checkForChanges: Effect.succeed({
    checked: false,
    state: DISABLED_LOCAL_SUPERVISOR_STATE,
  }),
  restartAndApply: Effect.succeed({
    accepted: false,
    failed: false,
    state: DISABLED_LOCAL_SUPERVISOR_STATE,
  }),
  dismissRollback: Effect.succeed(DISABLED_LOCAL_SUPERVISOR_STATE),
  markBootstrapComplete: Effect.fnUntraced(function* () {}),
  notifyStartupFailure: Effect.fnUntraced(function* () {}),
  listen: Effect.void,
});

const make = Effect.gen(function* () {
  const config = yield* DesktopConfig.DesktopConfig;
  const desktopState = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  const electronApp = yield* ElectronApp.ElectronApp;

  const socketPath = Option.getOrNull(config.localSupervisorSocket);
  const isSupervised = config.localSupervised && socketPath !== null;
  const runningFingerprint = Option.getOrNull(config.localBuildFingerprint);
  const rollbackReason = Option.getOrNull(config.localRollbackReason);
  const rollbackLogPath = Option.getOrNull(config.localRollbackLogPath);

  const initialState: LocalSupervisorState = isSupervised
    ? {
        supervised: true,
        phase: "up-to-date",
        runningFingerprint,
        currentFingerprint: runningFingerprint,
        errorMessage: null,
        errorLogPath: null,
        rollback:
          rollbackReason !== null ? { reason: rollbackReason, logPath: rollbackLogPath } : null,
      }
    : DISABLED_LOCAL_SUPERVISOR_STATE;

  const stateRef = yield* Ref.make(initialState);
  const stateChanges = yield* PubSub.sliding<LocalSupervisorState>(16);
  // Serialize writes and publishes against subscription so snapshots cannot overlap the first change.
  const stateMutex = yield* Semaphore.make(1);
  const bootstrapCompleteRef = yield* Ref.make(false);
  const backendReadyRef = yield* Ref.make(false);
  const readySentRef = yield* Ref.make(false);
  const failureExitingRef = yield* Ref.make(false);

  const setStateAndPublish = (
    update: (current: LocalSupervisorState) => LocalSupervisorState,
  ): Effect.Effect<LocalSupervisorState> =>
    stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* Ref.updateAndGet(stateRef, update);
        yield* PubSub.publish(stateChanges, next);
        return next;
      }),
    );

  const requestSupervisor = (
    payload: Record<string, unknown>,
    timeoutMs = SHORT_IPC_TIMEOUT_MS,
  ) => {
    if (!isSupervised || socketPath === null) return Effect.succeed<SupervisorReply | null>(null);
    return Effect.promise(() => sendSupervisorMessage(socketPath, payload, timeoutMs));
  };

  const maybeReportReady = Effect.fn("desktop.localSupervisor.maybeReportReady")(function* () {
    if (!isSupervised) return;
    const bootstrapDone = yield* Ref.get(bootstrapCompleteRef);
    const backendDone = yield* Ref.get(backendReadyRef);
    if (!bootstrapDone || !backendDone) return;
    const alreadySent = yield* Ref.getAndSet(readySentRef, true);
    if (alreadySent) return;
    yield* requestSupervisor({
      type: "ready",
      pid: process.pid,
      fingerprint: runningFingerprint,
    });
    yield* logInfo("reported local build ready to supervisor", {
      fingerprint: runningFingerprint?.slice(0, 12) ?? null,
    });
  });

  const markBootstrapComplete = Effect.fn("desktop.localSupervisor.markBootstrapComplete")(
    function* (options?: { readonly backendRequired?: boolean }) {
      if (!isSupervised) return;
      yield* Ref.set(bootstrapCompleteRef, true);
      if (options?.backendRequired === false) {
        yield* Ref.set(backendReadyRef, true);
      } else if (
        (yield* SubscriptionRef.get(desktopState.primaryBackendStartup))._tag === "Ready"
      ) {
        yield* Ref.set(backendReadyRef, true);
      }
      yield* maybeReportReady();
      yield* checkForChanges().pipe(Effect.ignore);
    },
  );

  const notifyStartupFailure = Effect.fn("desktop.localSupervisor.notifyStartupFailure")(function* (
    reason: string,
    output?: string,
  ) {
    if (!isSupervised) return;
    yield* requestSupervisor({
      type: "startup-failed",
      reason,
      output: output ?? "",
    });
    yield* logWarning("reported startup failure to supervisor", { reason });
  });

  const checkForChanges = Effect.fn("desktop.localSupervisor.checkForChanges")(function* () {
    const current = yield* Ref.get(stateRef);
    if (!isSupervised || current.phase === "building" || current.phase === "restarting") {
      return { checked: false, state: current };
    }
    const reply = yield* requestSupervisor({ type: "check-changes" });
    if (!reply || reply.ok !== true) {
      return { checked: false, state: yield* Ref.get(stateRef) };
    }
    const changed = reply.changed === true;
    const currentFingerprint =
      typeof reply.currentFingerprint === "string"
        ? reply.currentFingerprint
        : current.currentFingerprint;
    const nextPhase: DesktopUpdateLocalPhase = changed
      ? current.phase === "build-failed" && currentFingerprint === current.currentFingerprint
        ? "build-failed"
        : "changes-available"
      : "up-to-date";

    if (
      nextPhase === current.phase &&
      currentFingerprint === current.currentFingerprint &&
      (nextPhase === "build-failed" ||
        (current.errorMessage === null && current.errorLogPath === null))
    ) {
      return { checked: true, state: current };
    }

    const next = yield* setStateAndPublish((prev) => {
      if (prev.phase === "building" || prev.phase === "restarting") return prev;
      return {
        ...prev,
        phase: nextPhase,
        currentFingerprint,
        ...(nextPhase !== "build-failed" ? { errorMessage: null, errorLogPath: null } : {}),
      };
    });
    return { checked: true, state: next };
  });

  const triggerRestartExit = Effect.gen(function* () {
    yield* Effect.yieldNow;
    yield* Ref.set(desktopState.quitting, true);
    yield* desktopWindow.flushMainWindowBounds.pipe(Effect.ignore);
    yield* shutdown.request;
    yield* shutdown.awaitComplete;
    yield* electronApp.exit(LOCAL_RESTART_EXIT_CODE);
  }).pipe(
    Effect.catchCause((cause) => logWarning("local supervisor restart exit failed", { cause })),
    Effect.forkDetach,
    Effect.asVoid,
  );

  const restartAndApply = Effect.fn("desktop.localSupervisor.restartAndApply")(function* () {
    const current = yield* Ref.get(stateRef);
    if (!isSupervised || current.phase === "building" || current.phase === "restarting") {
      return { accepted: false, failed: false, state: current };
    }

    yield* setStateAndPublish((prev) => ({
      ...prev,
      phase: "building",
      errorMessage: null,
      errorLogPath: null,
    }));

    const reply = yield* requestSupervisor({ type: "rebuild-and-restart" }, REBUILD_IPC_TIMEOUT_MS);
    if (reply && reply.ok === true && reply.action === "restart") {
      const restartingState = yield* setStateAndPublish((prev) => ({
        ...prev,
        phase: "restarting",
        errorMessage: null,
        errorLogPath: null,
      }));
      yield* triggerRestartExit;
      return { accepted: true, failed: false, state: restartingState };
    }

    const failedState = yield* setStateAndPublish((prev) => ({
      ...prev,
      phase: "build-failed",
      errorMessage: reply?.error ?? "Could not reach the local build supervisor.",
      errorLogPath: typeof reply?.logPath === "string" ? reply.logPath : null,
    }));
    return { accepted: true, failed: true, state: failedState };
  });

  const dismissRollback = Effect.fn("desktop.localSupervisor.dismissRollback")(function* () {
    const current = yield* Ref.get(stateRef);
    if (!isSupervised || current.rollback === null) return current;
    return yield* setStateAndPublish((prev) => ({ ...prev, rollback: null }));
  });

  const listen: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    if (!isSupervised) return;

    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    // Report readiness (once desktop bootstrap also completes) or immediate startup failure.
    yield* SubscriptionRef.changes(desktopState.primaryBackendStartup).pipe(
      Stream.runForEach(
        Effect.fnUntraced(function* (startup) {
          if (startup._tag === "Ready") {
            yield* Ref.set(backendReadyRef, true);
            yield* maybeReportReady();
            // Run one check right after startup so rolled-back builds immediately surface pending changes.
            yield* checkForChanges().pipe(Effect.ignore);
            return;
          }
          if (startup._tag !== "Failing") return;
          if (yield* Ref.get(readySentRef)) return;
          if (yield* Ref.getAndSet(failureExitingRef, true)) return;
          yield* notifyStartupFailure(startup.reason, startup.output);
          yield* Ref.set(desktopState.quitting, true);
          yield* shutdown.request;
          yield* shutdown.awaitComplete;
          yield* electronApp.exit(LOCAL_STARTUP_FAILURE_EXIT_CODE);
        }),
      ),
      Effect.forkScoped,
    );

    // Check promptly when the user switches back to the T3 Code window.
    yield* electronApp.on("browser-window-focus", () => {
      runFork(checkForChanges().pipe(Effect.ignore));
    });

    // Calm background poll in supervised local-checkout mode only.
    yield* checkForChanges().pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced(CHECK_CHANGES_INTERVAL)),
      Effect.forkScoped,
    );
  });

  return DesktopLocalSupervisor.of({
    isSupervised,
    getState: Ref.get(stateRef),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(stateChanges);
        const latest = yield* Ref.get(stateRef);
        return { latest, changes: Stream.fromSubscription(subscription) };
      }),
    ),
    checkForChanges: checkForChanges(),
    restartAndApply: restartAndApply(),
    dismissRollback: dismissRollback(),
    markBootstrapComplete,
    notifyStartupFailure,
    listen,
  });
});

export const layer = Layer.effect(DesktopLocalSupervisor, make);
