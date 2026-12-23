import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "./HostProcess.ts";

export type LinuxKeyringLockState = "locked" | "unlocked" | "unavailable";

export const LINUX_KEYRING_PROBE_TIMEOUT_MS = 750;

const DBUS_PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";
const SECRET_SERVICE_BUS_NAME = "org.freedesktop.secrets";
const SECRET_SERVICE_COLLECTION_INTERFACE = "org.freedesktop.Secret.Collection";
const SECRET_SERVICE_LOCKED_PROPERTY = "Locked";
const SECRET_SERVICE_OBJECT_PATHS = [
  "/org/freedesktop/secrets/aliases/default",
  "/org/freedesktop/secrets/collection/login",
] as const;

const SESSION_ADDRESS_PREFIX = "DBUS_SESSION_BUS_ADDRESS=";

export interface LinuxKeyringProbeCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
}

export type LinuxKeyringProbeCommandRunner = (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}) => Effect.Effect<LinuxKeyringProbeCommandOutput | undefined>;

export interface ProbeLinuxKeyringLockStateOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly runCommand?: LinuxKeyringProbeCommandRunner;
  readonly timeoutMs?: number;
}

// D-Bus unix:path values keep ASCII alphanumerics and `_-./\` literal and percent-encode other bytes.
function encodeDbusUnixPath(socketPath: string): string {
  const bytes = new TextEncoder().encode(socketPath);
  let encoded = "";
  for (const byte of bytes) {
    const isUnescaped =
      (byte >= 0x30 && byte <= 0x39) ||
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      byte === 0x5f ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x2f ||
      byte === 0x5c;
    encoded += isUnescaped
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `unix:path=${encoded}`;
}

function parseDbusSessionFile(content: string): string | undefined {
  if (!content.startsWith(SESSION_ADDRESS_PREFIX)) return undefined;
  let end = content.length;
  while (
    end > SESSION_ADDRESS_PREFIX.length &&
    (content[end - 1] === "\n" || content[end - 1] === "\r")
  ) {
    end--;
  }
  const address = content.slice(SESSION_ADDRESS_PREFIX.length, end).trim();
  if (address.length === 0 || address === "autolaunch:" || address === "disabled:") {
    return undefined;
  }
  return address;
}

function parseBusctlVariantBoolean(stdout: string): boolean | undefined {
  const trimmed = stdout.trim();
  if (trimmed === "v b true") return true;
  if (trimmed === "v b false") return false;
  return undefined;
}

// Shares the enclosing probeLinuxKeyringLockState span.
const resolveLinuxSessionBusAddress = Effect.fnUntraced(function* (input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly userId: number | undefined;
  readonly fileSystem: FileSystem.FileSystem | undefined;
}): Effect.fn.Return<string | undefined> {
  const configured = input.environment.DBUS_SESSION_BUS_ADDRESS?.trim();
  if (configured === "disabled:") return undefined;
  if (configured !== undefined && configured.length > 0 && configured !== "autolaunch:") {
    return configured;
  }
  if (input.fileSystem === undefined) return undefined;

  const runtimeDirs: Array<string> = [];
  const xdgRuntimeDir = input.environment.XDG_RUNTIME_DIR?.trim();
  if (xdgRuntimeDir !== undefined && xdgRuntimeDir.length > 0) {
    runtimeDirs.push(xdgRuntimeDir);
  }
  if (input.userId !== undefined) {
    const userRuntimeDir = `/run/user/${input.userId}`;
    if (!runtimeDirs.includes(userRuntimeDir)) {
      runtimeDirs.push(userRuntimeDir);
    }
  }

  for (const runtimeDir of runtimeDirs) {
    const busPath = `${runtimeDir}/bus`;
    const hasBusSocket = yield* input.fileSystem
      .exists(busPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (hasBusSocket) {
      return encodeDbusUnixPath(busPath);
    }
  }

  for (const runtimeDir of runtimeDirs) {
    const sessionContent = yield* input.fileSystem
      .readFileString(`${runtimeDir}/dbus-session`)
      .pipe(Effect.orElseSucceed(() => ""));
    const address = parseDbusSessionFile(sessionContent);
    if (address !== undefined) {
      return address;
    }
  }

  return undefined;
});

const runWithSpawner =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]): LinuxKeyringProbeCommandRunner =>
  ({ command, args, env, timeoutMs }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, [...args], {
            stdin: "ignore",
            stderr: "ignore",
            env,
            extendEnv: true,
            forceKillAfter: Duration.millis(250),
          }),
        );
        const [stdout, exitCode] = yield* Effect.all(
          [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
          { concurrency: 2 },
        );
        return { exitCode: Number(exitCode), stdout } satisfies LinuxKeyringProbeCommandOutput;
      }),
    ).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );

/**
 * Probes the Linux Secret Service (`org.freedesktop.secrets`) collection `Locked` property
 * without prompting, unlocking, or auto-starting a daemon. Immediately returns `"unavailable"`
 * off Linux or when no D-Bus session bus is reachable.
 */
export const probeLinuxKeyringLockState = Effect.fn("linuxSecretService.probeLockState")(function* (
  options: ProbeLinuxKeyringLockStateOptions = {},
): Effect.fn.Return<LinuxKeyringLockState> {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux") return "unavailable";

  const environment = options.environment ?? (yield* HostProcess.Environment);
  const userId = yield* HostProcess.UserId;
  const fileSystem =
    options.fileSystem ?? Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const spawner =
    options.spawner ??
    Option.getOrUndefined(yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner));
  const runCommand =
    options.runCommand ?? (spawner === undefined ? undefined : runWithSpawner(spawner));
  if (runCommand === undefined) return "unavailable";

  const timeoutMs = options.timeoutMs ?? LINUX_KEYRING_PROBE_TIMEOUT_MS;

  const probe = Effect.gen(function* () {
    const busAddress = yield* resolveLinuxSessionBusAddress({
      environment,
      userId,
      fileSystem,
    });
    if (busAddress === undefined) return "unavailable" as const;

    const probeEnv: NodeJS.ProcessEnv = {
      ...(environment.PATH === undefined ? {} : { PATH: environment.PATH }),
      DBUS_SESSION_BUS_ADDRESS: busAddress,
    };

    for (const objectPath of SECRET_SERVICE_OBJECT_PATHS) {
      // Use explicit Properties.Get via `busctl call`: `busctl get-property` ignores `--auto-start=no`
      // on systemd 259 and would D-Bus-activate an inactive Secret Service daemon.
      const result = yield* runCommand({
        command: "busctl",
        args: [
          "--user",
          "--auto-start=no",
          "call",
          SECRET_SERVICE_BUS_NAME,
          objectPath,
          DBUS_PROPERTIES_INTERFACE,
          "Get",
          "ss",
          SECRET_SERVICE_COLLECTION_INTERFACE,
          SECRET_SERVICE_LOCKED_PROPERTY,
        ],
        env: probeEnv,
        timeoutMs,
      }).pipe(Effect.orElseSucceed(() => undefined));

      if (result === undefined) {
        return "unavailable" as const;
      }
      if (result.exitCode === 0) {
        const locked = parseBusctlVariantBoolean(result.stdout);
        if (locked === true) return "locked" as const;
        if (locked === false) return "unlocked" as const;
      }
    }
    return "unavailable" as const;
  });

  return yield* probe.pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.map(Option.getOrElse(() => "unavailable" as const)),
  );
});
