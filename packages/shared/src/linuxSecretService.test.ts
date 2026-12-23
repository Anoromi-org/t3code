import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "./HostProcess.ts";
import {
  LINUX_KEYRING_PROBE_TIMEOUT_MS,
  probeLinuxKeyringLockState,
  type LinuxKeyringProbeCommandOutput,
} from "./linuxSecretService.ts";

interface RecordedCall {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, unknown>> | undefined;
  readonly forceKillAfter: unknown;
}

function makeFakeSpawner(
  responder: (call: RecordedCall) => Effect.Effect<LinuxKeyringProbeCommandOutput>,
) {
  const calls: Array<RecordedCall> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) {
      return Effect.die("Expected standard command");
    }
    const call: RecordedCall = {
      command: command.command,
      args: command.args.map((word) => String(word)),
      env: command.options.env,
      forceKillAfter: command.options.forceKillAfter,
    };
    calls.push(call);
    return responder(call).pipe(
      Effect.map((result) =>
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(result.exitCode),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: null as never,
          stdout: Stream.make(new TextEncoder().encode(result.stdout)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => null as never,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
  });
  return { spawner, calls };
}

function makeMemoryFs(files: Readonly<Record<string, string>> = {}) {
  return FileSystem.layerNoop({
    exists: (path) => Effect.succeed(path in files),
    readFileString: (path) =>
      path in files
        ? Effect.succeed(files[path]!)
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: path,
            }),
          ),
  });
}

describe("probeLinuxKeyringLockState", () => {
  it.effect.each(["darwin", "win32"] as const)(
    "immediately returns unavailable without probing on %s",
    (platform) =>
      Effect.gen(function* () {
        const { spawner, calls } = makeFakeSpawner(() =>
          Effect.succeed({ exitCode: 0, stdout: "v b true\n" }),
        );
        const state = yield* probeLinuxKeyringLockState().pipe(
          Effect.provide(makeMemoryFs({ "/run/user/1000/bus": "" })),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.UserId, 1000),
          Effect.provideService(HostProcess.Environment, {
            DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
          }),
        );
        expect(state).toBe("unavailable");
        expect(calls).toEqual([]);
      }),
  );

  it.effect("returns locked when aliases/default reports v b true", () =>
    Effect.gen(function* () {
      const { spawner, calls } = makeFakeSpawner(() =>
        Effect.succeed({ exitCode: 0, stdout: "v b true\n" }),
      );
      const state = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(makeMemoryFs()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        }),
      );
      expect(state).toBe("locked");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        command: "busctl",
        args: [
          "--user",
          "--auto-start=no",
          "call",
          "org.freedesktop.secrets",
          "/org/freedesktop/secrets/aliases/default",
          "org.freedesktop.DBus.Properties",
          "Get",
          "ss",
          "org.freedesktop.Secret.Collection",
          "Locked",
        ],
        env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
      });
      expect(calls[0]?.forceKillAfter).toBeDefined();
    }),
  );

  it.effect("returns unlocked when aliases/default reports v b false without fallback", () =>
    Effect.gen(function* () {
      const { spawner, calls } = makeFakeSpawner(() =>
        Effect.succeed({ exitCode: 0, stdout: "v b false\n" }),
      );
      const state = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(makeMemoryFs({ "/run/user/1000/bus": "" })),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {}),
      );
      expect(state).toBe("unlocked");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.env?.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1000/bus");
    }),
  );

  it.effect("falls back to collection/login when aliases/default exits non-zero", () =>
    Effect.gen(function* () {
      const { spawner, calls } = makeFakeSpawner((call) =>
        Effect.succeed(
          call.args.includes("/org/freedesktop/secrets/collection/login")
            ? { exitCode: 0, stdout: "v b true\n" }
            : { exitCode: 1, stdout: "" },
        ),
      );
      const state = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(
          makeMemoryFs({
            "/run/user/1000/dbus-session":
              "DBUS_SESSION_BUS_ADDRESS=unix:abstract=/tmp/dbus-session\n",
          }),
        ),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {}),
      );
      expect(state).toBe("locked");
      expect(calls).toHaveLength(2);
      expect(calls[1]?.args).toContain("/org/freedesktop/secrets/collection/login");
      expect(calls[1]?.env?.DBUS_SESSION_BUS_ADDRESS).toBe("unix:abstract=/tmp/dbus-session");
    }),
  );

  it.effect(
    "returns unavailable without spawning when no session bus is reachable or disabled",
    () =>
      Effect.gen(function* () {
        const { spawner, calls } = makeFakeSpawner(() =>
          Effect.succeed({ exitCode: 0, stdout: "v b true\n" }),
        );
        for (const env of [
          {},
          { DBUS_SESSION_BUS_ADDRESS: "disabled:" },
          { DBUS_SESSION_BUS_ADDRESS: "autolaunch:" },
        ]) {
          const state = yield* probeLinuxKeyringLockState().pipe(
            Effect.provide(makeMemoryFs()),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.provideService(HostProcess.UserId, 1000),
            Effect.provideService(HostProcess.Environment, env),
          );
          expect(state).toBe("unavailable");
        }
        expect(calls).toEqual([]);
      }),
  );

  it.effect("returns unavailable when busctl times out or fails to spawn", () =>
    Effect.gen(function* () {
      const { spawner: hangingSpawner, calls: hangCalls } = makeFakeSpawner(() => Effect.never);
      const pending = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(makeMemoryFs()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, hangingSpawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        }),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(`${LINUX_KEYRING_PROBE_TIMEOUT_MS} millis`);
      expect(yield* Fiber.join(pending)).toBe("unavailable");
      // A timed-out first probe must not run a second fallback probe.
      expect(hangCalls).toHaveLength(1);

      const missingBusctl = ChildProcessSpawner.make(() =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcessSpawner",
            method: "spawn",
            pathOrDescriptor: "busctl",
          }),
        ),
      );
      const missingState = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(makeMemoryFs()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, missingBusctl),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        }),
      );
      expect(missingState).toBe("unavailable");
    }),
  );

  it.effect("bounds stalled filesystem session-bus discovery by the probe timeout", () =>
    Effect.gen(function* () {
      const { spawner, calls } = makeFakeSpawner(() =>
        Effect.succeed({ exitCode: 0, stdout: "v b true\n" }),
      );
      const stalledFs = FileSystem.layerNoop({
        exists: () => Effect.never,
      });
      const pending = yield* probeLinuxKeyringLockState().pipe(
        Effect.provide(stalledFs),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(`${LINUX_KEYRING_PROBE_TIMEOUT_MS} millis`);
      expect(yield* Fiber.join(pending)).toBe("unavailable");
      expect(calls).toEqual([]);
    }),
  );
});
