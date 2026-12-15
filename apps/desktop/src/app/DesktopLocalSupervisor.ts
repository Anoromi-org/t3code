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
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";

export const LOCAL_RESTART_EXIT_CODE = 76;
export const LOCAL_STARTUP_FAILURE_EXIT_CODE = 77;
const CHECK_CHANGES_INTERVAL = Duration.seconds(8);
const SHORT_IPC_TIMEOUT_MS = 5_000;
const REBUILD_IPC_TIMEOUT_MS = 10 * 60_000;

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-local-supervisor",
);

const DISABLED_STATE: DesktopLocalBuildState = {
  supervised: false,
  status: "disabled",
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
    readonly getState: Effect.Effect<DesktopLocalBuildState>;
    readonly checkForChanges: Effect.Effect<DesktopLocalBuildState>;
    readonly restartAndApply: Effect.Effect<DesktopLocalBuildRestartResult>;
    readonly dismissRollback: Effect.Effect<DesktopLocalBuildState>;
    readonly markBootstrapComplete: (options?: {
      readonly backendRequired?: boolean;
    }) => Effect.Effect<void>;
    readonly notifyStartupFailure: (reason: string, output?: string) => Effect.Effect<void>;
    readonly listen: Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/app/DesktopLocalSupervisor") {}

const make = Effect.gen(function* () {
  const config = yield* DesktopConfig.DesktopConfig;
  const desktopState = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;

  const socketPath = Option.getOrNull(config.localSupervisorSocket);
  const isSupervised = config.localSupervised && socketPath !== null;
  const runningFingerprint = Option.getOrNull(config.localBuildFingerprint);
  const rollbackReason = Option.getOrNull(config.localRollbackReason);
  const rollbackLogPath = Option.getOrNull(config.localRollbackLogPath);

  const initialState: DesktopLocalBuildState = isSupervised
    ? {
        supervised: true,
        status: "up-to-date",
        runningFingerprint,
        currentFingerprint: runningFingerprint,
        errorMessage: null,
        errorLogPath: null,
        rollback:
          rollbackReason !== null ? { reason: rollbackReason, logPath: rollbackLogPath } : null,
      }
    : DISABLED_STATE;

  const stateRef = yield* Ref.make(initialState);
  const bootstrapCompleteRef = yield* Ref.make(false);
  const backendReadyRef = yield* Ref.make(false);
  const readySentRef = yield* Ref.make(false);
  const failureExitingRef = yield* Ref.make(false);

  const setStateAndBroadcast = Effect.fnUntraced(function* (
    update: (current: DesktopLocalBuildState) => DesktopLocalBuildState,
  ) {
    const next = yield* Ref.updateAndGet(stateRef, update);
    yield* electronWindow.sendAll(IpcChannels.LOCAL_BUILD_STATE_CHANNEL, next);
    return next;
  });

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
    if (!isSupervised || current.status === "building" || current.status === "restarting") {
      return current;
    }
    const reply = yield* requestSupervisor({ type: "check-changes" });
    if (!reply || reply.ok !== true) {
      return yield* Ref.get(stateRef);
    }
    const changed = reply.changed === true;
    const currentFingerprint =
      typeof reply.currentFingerprint === "string"
        ? reply.currentFingerprint
        : current.currentFingerprint;
    const nextStatus = changed
      ? current.status === "build-failed" && currentFingerprint === current.currentFingerprint
        ? "build-failed"
        : "changes-available"
      : "up-to-date";

    if (
      nextStatus === current.status &&
      currentFingerprint === current.currentFingerprint &&
      (nextStatus === "build-failed" ||
        (current.errorMessage === null && current.errorLogPath === null))
    ) {
      return current;
    }

    return yield* setStateAndBroadcast((prev) => {
      if (prev.status === "building" || prev.status === "restarting") return prev;
      return {
        ...prev,
        status: nextStatus,
        currentFingerprint,
        ...(nextStatus !== "build-failed" ? { errorMessage: null, errorLogPath: null } : {}),
      };
    });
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
    if (!isSupervised) {
      return { accepted: false, state: current };
    }
    if (current.status === "building" || current.status === "restarting") {
      return { accepted: false, state: current };
    }

    yield* setStateAndBroadcast((prev) => ({
      ...prev,
      status: "building",
      errorMessage: null,
      errorLogPath: null,
    }));

    const reply = yield* requestSupervisor({ type: "rebuild-and-restart" }, REBUILD_IPC_TIMEOUT_MS);
    if (reply && reply.ok === true && reply.action === "restart") {
      const restartingState = yield* setStateAndBroadcast((prev) => ({
        ...prev,
        status: "restarting",
        errorMessage: null,
        errorLogPath: null,
      }));
      yield* triggerRestartExit;
      return { accepted: true, state: restartingState };
    }

    const failedState = yield* setStateAndBroadcast((prev) => ({
      ...prev,
      status: "build-failed",
      errorMessage: reply?.error ?? "Could not reach the local build supervisor.",
      errorLogPath: typeof reply?.logPath === "string" ? reply.logPath : null,
    }));
    return { accepted: false, state: failedState };
  });

  const dismissRollback = Effect.fn("desktop.localSupervisor.dismissRollback")(function* () {
    const current = yield* Ref.get(stateRef);
    if (!isSupervised || current.rollback === null) return current;
    return yield* setStateAndBroadcast((prev) => ({ ...prev, rollback: null }));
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
    checkForChanges: checkForChanges(),
    restartAndApply: restartAndApply(),
    dismissRollback: dismissRollback(),
    markBootstrapComplete,
    notifyStartupFailure,
    listen,
  });
});

export const layer = Layer.effect(DesktopLocalSupervisor, make);
