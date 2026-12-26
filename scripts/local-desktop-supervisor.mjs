import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { ensureAppleSpeechBuilt } from "../apps/desktop/scripts/build-apple-speech.mjs";
import { ensureBrowserSecretBuilt } from "../apps/desktop/scripts/build-browser-secret.mjs";
import {
  desktopDir,
  resolveElectronLaunchCommand,
} from "../apps/desktop/scripts/electron-launcher.mjs";
import {
  resolveElectronRuntimeEnvironment,
  T3CODE_LOCAL_LAUNCH_ENV_KEEP,
} from "../apps/desktop/scripts/launch-environment.mjs";
import {
  resolveDesktopOzoneArgs,
  resolveDesktopOzoneEnv,
} from "../apps/desktop/scripts/runtime-args.mjs";
import {
  computeNodePtyFingerprint,
  evaluateLocalBuildState,
  readBuildStamps,
  resolveLocalStateDir,
  resolveNodePtyDir,
  writeBuildStamps,
} from "./local-desktop-fingerprint.mjs";

export const LOCAL_RESTART_EXIT_CODE = 76;
export const LOCAL_STARTUP_FAILURE_EXIT_CODE = 77;
export const ARTIFACT_LOCK_FILENAME = "artifact.lock";
export const ACTIVE_SUPERVISOR_FILENAME = "active-supervisor.json";
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone supervisor script has no Effect runtime.
const hostPlatform = process.platform;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone supervisor script has no Effect runtime.
const hostArch = process.arch;
const DEFAULT_STARTUP_TIMEOUT_MS = 90_000;
const DEFAULT_LOCK_POLL_INTERVAL_MS = 100;
const STALE_LOCK_CORRUPT_GRACE_MS = 5_000;
const ACTIVE_SUPERVISOR_PROBE_TIMEOUT_MS = 500;
const MAX_CAPTURED_OUTPUT_BYTES = 128 * 1024;
const MAX_RETAINED_LOGS = 20;
let supervisorInstanceCounter = 0;

class ArtifactLockAbortedError extends Error {
  constructor() {
    super("Artifact lock acquisition was aborted.");
    this.name = "ArtifactLockAbortedError";
  }
}

export function isInterruptExit(exit) {
  if (!exit) return false;
  return (
    exit.signal === "SIGINT" || exit.signal === "SIGTERM" || exit.code === 130 || exit.code === 143
  );
}

function exitCodeForSignal(signal) {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

function resolveInterruptExitCode(exit, fallbackSignal = null) {
  if (typeof exit?.code === "number") return exit.code;
  if (exit?.signal) return exitCodeForSignal(exit.signal);
  if (fallbackSignal) return exitCodeForSignal(fallbackSignal);
  return 130;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM");
  }
}

function sleepAbortable(ms, abortSignal) {
  if (abortSignal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function withReclaimMutex(lockPath, corruptGraceMs, fn) {
  const reclaimPath = `${lockPath}.reclaim`;
  let handle = null;
  try {
    handle = await NodeFSP.open(reclaimPath, "wx");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      try {
        const stat = await NodeFSP.stat(reclaimPath);
        const raw = await NodeFSP.readFile(reclaimPath, "utf8");
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          // May be mid-write or corrupt.
        }
        const deadHolder = Number.isInteger(parsed?.pid) && !isProcessAlive(parsed.pid);
        if (deadHolder || Date.now() - stat.mtimeMs >= corruptGraceMs) {
          await NodeFSP.rm(reclaimPath, { force: true }).catch(() => {});
        }
      } catch {
        // Reclaim mutex already released.
      }
      return false;
    }
    throw error;
  }
  try {
    await handle.writeFile(`${JSON.stringify({ pid: process.pid })}\n`, "utf8");
    await handle.close();
    handle = null;
    await fn();
    return true;
  } finally {
    if (handle !== null) await handle.close().catch(() => {});
    await NodeFSP.rm(reclaimPath, { force: true }).catch(() => {});
  }
}

export async function acquireCrossProcessLock(
  lockPath,
  {
    abortSignal,
    pollIntervalMs = DEFAULT_LOCK_POLL_INTERVAL_MS,
    corruptGraceMs = STALE_LOCK_CORRUPT_GRACE_MS,
    onWait,
  } = {},
) {
  NodeFS.mkdirSync(NodePath.dirname(lockPath), { recursive: true });
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const waitStartedAt = Date.now();
  let loggedWait = false;

  for (;;) {
    if (abortSignal?.aborted) return null;

    let handle = null;
    try {
      handle = await NodeFSP.open(lockPath, "wx");
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
    }

    if (handle !== null) {
      try {
        await handle.writeFile(
          `${JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() })}\n`,
          "utf8",
        );
      } catch (error) {
        await handle.close().catch(() => {});
        await NodeFSP.rm(lockPath, { force: true }).catch(() => {});
        throw error;
      }
      await handle.close();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        try {
          const raw = await NodeFSP.readFile(lockPath, "utf8");
          const parsed = JSON.parse(raw);
          if (parsed?.token !== token) return;
        } catch {
          return;
        }
        await NodeFSP.rm(lockPath, { force: true }).catch(() => {});
      };
    }

    let stat;
    let raw;
    try {
      stat = await NodeFSP.stat(lockPath);
      raw = await NodeFSP.readFile(lockPath, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        continue;
      }
      throw error;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Newly created lock file may still be mid-write, or corrupt.
    }

    if (parsed && Number.isInteger(parsed.pid)) {
      if (isProcessAlive(parsed.pid)) {
        onWait?.(parsed.pid);
        if (!loggedWait && Date.now() - waitStartedAt >= 500) {
          loggedWait = true;
          process.stderr.write(
            `[t3code-local] Waiting for another t3code-local build/artifact operation (pid ${parsed.pid})…\n`,
          );
        }
        await sleepAbortable(pollIntervalMs, abortSignal);
        continue;
      }

      // Holder PID is gone; serialize stale reclamation so two waiters cannot unlink a live replacement.
      const reclaimed = await withReclaimMutex(lockPath, corruptGraceMs, async () => {
        try {
          const stat2 = await NodeFSP.stat(lockPath);
          const raw2 = await NodeFSP.readFile(lockPath, "utf8");
          const parsed2 = JSON.parse(raw2);
          if (
            stat2.ino === stat.ino &&
            parsed2?.token === parsed.token &&
            !isProcessAlive(parsed2.pid)
          ) {
            await NodeFSP.rm(lockPath, { force: true });
          }
        } catch {
          // Lock was already released or replaced.
        }
      });
      if (!reclaimed) {
        await sleepAbortable(Math.min(pollIntervalMs, 25), abortSignal);
      }
      continue;
    }

    if (Date.now() - stat.mtimeMs >= corruptGraceMs) {
      const reclaimed = await withReclaimMutex(lockPath, corruptGraceMs, async () => {
        try {
          const stat2 = await NodeFSP.stat(lockPath);
          if (
            stat2.ino === stat.ino &&
            stat2.mtimeMs === stat.mtimeMs &&
            Date.now() - stat2.mtimeMs >= corruptGraceMs
          ) {
            await NodeFSP.rm(lockPath, { force: true });
          }
        } catch {
          // Lock was already released or replaced.
        }
      });
      if (!reclaimed) {
        await sleepAbortable(Math.min(pollIntervalMs, 25), abortSignal);
      }
      continue;
    }

    await sleepAbortable(Math.min(pollIntervalMs, 50), abortSignal);
  }
}

function sendControlMessageWithTimeout(
  socketPath,
  payload,
  timeoutMs = ACTIVE_SUPERVISOR_PROBE_TIMEOUT_MS,
) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const socket = NodeNet.createConnection({ path: socketPath });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();

    socket.setEncoding("utf8");
    socket.once("error", () => finish(null));
    socket.once("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      try {
        finish(JSON.parse(buffer.slice(0, newline).trim()));
      } catch {
        finish(null);
      }
    });
    socket.once("end", () => finish(null));
  });
}

async function probeActiveSupervisor(
  stateDir,
  { timeoutMs = ACTIVE_SUPERVISOR_PROBE_TIMEOUT_MS } = {},
) {
  const recordPath = NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME);
  let record;
  try {
    record = JSON.parse(await NodeFSP.readFile(recordPath, "utf8"));
  } catch {
    return null;
  }
  if (
    !record ||
    !Number.isInteger(record.pid) ||
    typeof record.socketPath !== "string" ||
    record.socketPath.length === 0
  ) {
    return null;
  }
  if (!isProcessAlive(record.pid)) return null;
  const reply = await sendControlMessageWithTimeout(
    record.socketPath,
    { type: "status" },
    timeoutMs,
  );
  if (!reply || reply.ok !== true) return null;
  return {
    pid: record.pid,
    socketPath: record.socketPath,
    healthy: reply.healthy === true,
    building: reply.building === true,
    runningFingerprint:
      typeof reply.runningFingerprint === "string" ? reply.runningFingerprint : "",
  };
}

function writeActiveSupervisorRecord(stateDir, socketPath) {
  const recordPath = NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME);
  const tempPath = `${recordPath}.${process.pid}.${Date.now()}.${++supervisorInstanceCounter}.tmp`;
  NodeFS.writeFileSync(
    tempPath,
    `${JSON.stringify({ pid: process.pid, socketPath, startedAt: Date.now() }, null, 2)}\n`,
    "utf8",
  );
  NodeFS.renameSync(tempPath, recordPath);
}

async function claimActiveSupervisorRecord(stateDir, socketPath) {
  const recordPath = NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME);
  const payload = `${JSON.stringify({ pid: process.pid, socketPath, startedAt: Date.now() }, null, 2)}\n`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await NodeFSP.open(recordPath, "wx");
      try {
        await handle.writeFile(payload, "utf8");
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
      const existing = await probeActiveSupervisor(stateDir);
      if (existing !== null) {
        return false;
      }
      await NodeFSP.rm(recordPath, { force: true }).catch(() => {});
    }
  }
  return false;
}

function removeActiveSupervisorRecord(stateDir, socketPath) {
  const recordPath = NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME);
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(recordPath, "utf8"));
    if (parsed?.socketPath === socketPath) {
      NodeFS.rmSync(recordPath, { force: true });
    }
  } catch {
    // Missing or already replaced by another supervisor.
  }
}

const SNAPSHOT_DIRECTORIES = [
  { key: "desktop", relativePath: "apps/desktop/dist-electron" },
  { key: "server", relativePath: "apps/server/dist" },
  { key: "web", relativePath: "apps/web/dist" },
];

function quoteShellArg(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function appendBounded(current, chunk, maxBytes = MAX_CAPTURED_OUTPUT_BYTES) {
  const combined = current + chunk;
  if (combined.length <= maxBytes) return combined;
  return combined.slice(combined.length - maxBytes);
}

function summarizeErrorOutput(output, fallback) {
  const lines = String(output ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return fallback;
  return lines.slice(-6).join("\n").slice(0, 500);
}

function writeLogFile(stateDir, prefix, content) {
  const logsDir = NodePath.join(stateDir, "logs");
  NodeFS.mkdirSync(logsDir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const logPath = NodePath.join(logsDir, `${prefix}-${stamp}-${process.pid}.log`);
  NodeFS.writeFileSync(logPath, content, "utf8");
  try {
    const entries = NodeFS.readdirSync(logsDir).sort();
    for (const stale of entries.slice(0, Math.max(0, entries.length - MAX_RETAINED_LOGS))) {
      NodeFS.rmSync(NodePath.join(logsDir, stale), { force: true });
    }
  } catch {
    // Log retention cleanup is best-effort.
  }
  return logPath;
}

async function copyDirectoryFast(source, destination) {
  await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
  if (hostPlatform === "linux") {
    const copied = await new Promise((resolve) => {
      const child = NodeChildProcess.spawn("cp", ["-a", "--reflink=auto", source, destination], {
        stdio: "ignore",
      });
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
    if (copied) return;
  }
  await NodeFSP.cp(source, destination, { recursive: true, verbatimSymlinks: true });
}

export function readLastGoodManifest(stateDir) {
  const manifestPath = NodePath.join(stateDir, "last-good", "manifest.json");
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
    if (
      parsed &&
      typeof parsed.buildFingerprint === "string" &&
      parsed.buildFingerprint.length > 0
    ) {
      return parsed;
    }
  } catch {
    // Missing or corrupt manifest means no usable rollback snapshot exists.
  }
  return null;
}

export async function snapshotWorkingBuild({
  repoRoot,
  stateDir,
  buildFingerprint,
  nodePtyFingerprint = null,
  nodePtyDir = resolveNodePtyDir(repoRoot),
  platform = hostPlatform,
  arch = hostArch,
}) {
  const lastGoodDir = NodePath.join(stateDir, "last-good");
  const stagingDir = NodePath.join(stateDir, `last-good.tmp.${process.pid}.${Date.now()}`);
  const previousDir = NodePath.join(stateDir, `last-good.prev.${process.pid}.${Date.now()}`);
  await NodeFSP.mkdir(stagingDir, { recursive: true });
  try {
    const capturedDirs = [];
    for (const entry of SNAPSHOT_DIRECTORIES) {
      const source = NodePath.join(repoRoot, entry.relativePath);
      if (!NodeFS.existsSync(source)) {
        throw new Error(`Cannot snapshot working build: missing ${entry.relativePath}`);
      }
      await copyDirectoryFast(source, NodePath.join(stagingDir, entry.key));
      capturedDirs.push(entry.key);
    }

    let capturedNodePty = false;
    if (nodePtyDir) {
      const ptyBinary = NodePath.join(nodePtyDir, "build", "Release", "pty.node");
      if (NodeFS.existsSync(ptyBinary)) {
        const target = NodePath.join(stagingDir, "native", "pty.node");
        await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
        await NodeFSP.copyFile(ptyBinary, target);
        capturedNodePty = true;
      }
    }

    let capturedBrowserSecret = false;
    if (platform === "linux") {
      const secretBinary = NodePath.join(
        repoRoot,
        "native",
        "browser-secret",
        "build",
        arch,
        "t3-browser-secret",
      );
      if (NodeFS.existsSync(secretBinary)) {
        const target = NodePath.join(stagingDir, "native", "t3-browser-secret");
        await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
        await NodeFSP.copyFile(secretBinary, target);
        capturedBrowserSecret = true;
      }
    }

    const manifest = {
      version: 1,
      buildFingerprint,
      nodePtyFingerprint,
      platform,
      arch,
      capturedAt: new Date().toISOString(),
      directories: capturedDirs,
      capturedNodePty,
      capturedBrowserSecret,
    };
    await NodeFSP.writeFile(
      NodePath.join(stagingDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    const hadPrevious = NodeFS.existsSync(lastGoodDir);
    if (hadPrevious) {
      await NodeFSP.rename(lastGoodDir, previousDir);
    }
    try {
      await NodeFSP.rename(stagingDir, lastGoodDir);
    } catch (error) {
      if (hadPrevious && NodeFS.existsSync(previousDir)) {
        await NodeFSP.rename(previousDir, lastGoodDir).catch(() => {});
      }
      throw error;
    }
    if (hadPrevious) {
      await NodeFSP.rm(previousDir, { recursive: true, force: true });
    }
    return manifest;
  } catch (error) {
    await NodeFSP.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function restoreWorkingBuild({
  repoRoot,
  stateDir,
  nodePtyDir = resolveNodePtyDir(repoRoot),
  platform = hostPlatform,
  arch = hostArch,
}) {
  const manifest = readLastGoodManifest(stateDir);
  if (!manifest) return null;

  const lastGoodDir = NodePath.join(stateDir, "last-good");
  for (const entry of SNAPSHOT_DIRECTORIES) {
    const source = NodePath.join(lastGoodDir, entry.key);
    if (!NodeFS.existsSync(source)) {
      throw new Error(`Rollback snapshot is incomplete: missing ${entry.key}`);
    }
    const destination = NodePath.join(repoRoot, entry.relativePath);
    const tempTarget = `${destination}.restore.${process.pid}.${Date.now()}`;
    const brokenTarget = `${destination}.broken.${process.pid}.${Date.now()}`;
    await copyDirectoryFast(source, tempTarget);
    const existed = NodeFS.existsSync(destination);
    if (existed) {
      await NodeFSP.rename(destination, brokenTarget);
    }
    try {
      await NodeFSP.rename(tempTarget, destination);
    } catch (error) {
      if (existed && NodeFS.existsSync(brokenTarget)) {
        await NodeFSP.rename(brokenTarget, destination).catch(() => {});
      }
      await NodeFSP.rm(tempTarget, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    if (existed) {
      await NodeFSP.rm(brokenTarget, { recursive: true, force: true }).catch(() => {});
    }
  }

  const savedPty = NodePath.join(lastGoodDir, "native", "pty.node");
  if (manifest.capturedNodePty && nodePtyDir && NodeFS.existsSync(savedPty)) {
    const target = NodePath.join(nodePtyDir, "build", "Release", "pty.node");
    await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
    const tempFile = `${target}.restore.${process.pid}`;
    await NodeFSP.copyFile(savedPty, tempFile);
    await NodeFSP.rename(tempFile, target);
  }

  const savedSecret = NodePath.join(lastGoodDir, "native", "t3-browser-secret");
  if (platform === "linux" && manifest.capturedBrowserSecret && NodeFS.existsSync(savedSecret)) {
    const target = NodePath.join(
      repoRoot,
      "native",
      "browser-secret",
      "build",
      arch,
      "t3-browser-secret",
    );
    await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
    const tempFile = `${target}.restore.${process.pid}`;
    await NodeFSP.copyFile(savedSecret, tempFile);
    await NodeFSP.chmod(tempFile, 0o755);
    await NodeFSP.rename(tempFile, target);
  }

  const existingStamps = readBuildStamps(stateDir);
  writeBuildStamps(stateDir, {
    installFingerprint: existingStamps?.installFingerprint ?? null,
    nodePtyFingerprint: manifest.nodePtyFingerprint ?? existingStamps?.nodePtyFingerprint ?? null,
    buildFingerprint: manifest.buildFingerprint,
  });

  return manifest;
}

function commandExistsOnPath(command, env) {
  if (!command) return false;
  if (command.includes("/") || command.includes("\\")) {
    try {
      NodeFS.accessSync(command, NodeFS.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  for (const dir of (env.PATH ?? "").split(NodePath.delimiter)) {
    if (!dir) continue;
    try {
      NodeFS.accessSync(NodePath.join(dir, command), NodeFS.constants.X_OK);
      return true;
    } catch {
      // Keep scanning PATH entries.
    }
  }
  return false;
}

export function resolveDefaultTerminalCommand({
  env = process.env,
  platform = hostPlatform,
  commandAvailable = (command) => commandExistsOnPath(command, env),
  shellCommand,
  stateDir = NodeOS.tmpdir(),
}) {
  if (platform === "darwin") {
    const scriptPath = NodePath.join(stateDir, `t3-triage-launch-${process.pid}.command`);
    NodeFS.mkdirSync(NodePath.dirname(scriptPath), { recursive: true });
    NodeFS.writeFileSync(scriptPath, `#!/usr/bin/env bash\n${shellCommand}\n`, { mode: 0o755 });
    return { command: "open", args: ["-a", "Terminal", scriptPath] };
  }

  const bashCmd = ["bash", "-lc", shellCommand];
  const isHyprland = Boolean(env.HYPRLAND_INSTANCE_SIGNATURE?.trim());
  const wrapHyprnav = (terminalCommand, terminalArgs) =>
    isHyprland && commandAvailable("hyprnav")
      ? {
          command: "hyprnav",
          args: ["spawn", "--print-workspace-id", "rand", "--", terminalCommand, ...terminalArgs],
        }
      : { command: terminalCommand, args: terminalArgs };

  const formatForTerminal = (terminal) => {
    const base = NodePath.basename(terminal);
    if (base === "ghostty") return wrapHyprnav(terminal, ["-e", ...bashCmd]);
    if (base === "kitty") return { command: terminal, args: ["--", ...bashCmd] };
    if (base === "alacritty") return { command: terminal, args: ["-e", ...bashCmd] };
    if (base === "wezterm") return { command: terminal, args: ["start", "--", ...bashCmd] };
    if (base === "foot") return { command: terminal, args: ["--", ...bashCmd] };
    if (base === "gnome-terminal") return { command: terminal, args: ["--", ...bashCmd] };
    if (base === "konsole") return { command: terminal, args: ["-e", ...bashCmd] };
    if (base === "xdg-terminal-exec") return { command: terminal, args: [...bashCmd] };
    return { command: terminal, args: ["-e", ...bashCmd] };
  };

  const envTerminal = env.TERMINAL?.trim();
  if (envTerminal && commandAvailable(envTerminal)) {
    return formatForTerminal(envTerminal);
  }

  if (isHyprland && commandAvailable("hyprnav") && commandAvailable("ghostty")) {
    return wrapHyprnav("ghostty", ["-e", ...bashCmd]);
  }

  const candidates = [
    "xdg-terminal-exec",
    "ghostty",
    "kitty",
    "alacritty",
    "wezterm",
    "foot",
    "gnome-terminal",
    "konsole",
    "x-terminal-emulator",
    "xterm",
  ];
  for (const candidate of candidates) {
    if (commandAvailable(candidate)) {
      return formatForTerminal(candidate);
    }
  }
  return null;
}

export function buildTriageShellCommand({
  repoRoot,
  nodePath = process.execPath,
  logPath,
  summary,
  baseDir,
}) {
  const distBin = NodePath.join(repoRoot, "apps", "server", "dist", "bin.mjs");
  const srcBin = NodePath.join(repoRoot, "apps", "server", "src", "bin.ts");
  const triageArgs = [
    "triage",
    ...(baseDir ? ["--base-dir", baseDir] : []),
    ...(logPath ? ["--log", logPath] : []),
    ...(summary ? ["--summary", summary] : []),
  ]
    .map(quoteShellArg)
    .join(" ");

  return [
    `printf '\\nT3 Code failed to start (and rollback was unavailable or also failed).\\n'`,
    `printf 'Failure log: %s\\n\\n' ${quoteShellArg(logPath)}`,
    `cd ${quoteShellArg(repoRoot)} || true`,
    `if [ -f ${quoteShellArg(distBin)} ]; then`,
    `  ${quoteShellArg(nodePath)} ${quoteShellArg(distBin)} ${triageArgs} || ${quoteShellArg(nodePath)} ${quoteShellArg(srcBin)} ${triageArgs}`,
    `elif [ -f ${quoteShellArg(srcBin)} ]; then`,
    `  ${quoteShellArg(nodePath)} ${quoteShellArg(srcBin)} ${triageArgs}`,
    `elif command -v t3 >/dev/null 2>&1; then`,
    `  t3 ${triageArgs}`,
    `else`,
    `  printf 'Could not locate t3 CLI. Inspect the log above manually.\\n'`,
    `fi`,
    `status=$?`,
    `if [ "$status" -ne 0 ]; then`,
    `  printf '\\nt3 triage exited with status %s. Log: %s\\n' "$status" ${quoteShellArg(logPath)}`,
    `  printf 'Press Enter to close...'`,
    `  read -r _ || true`,
    `fi`,
  ].join("\n");
}

function isProcessGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM");
  }
}

function killProcessTree(child, signal) {
  if (hostPlatform !== "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill if the process group is already gone.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Child may already have exited.
  }
}

async function waitForProcessGroupExit(pgid, { graceMs = 2_000, pollMs = 25 } = {}) {
  if (hostPlatform === "win32" || !Number.isInteger(pgid) || pgid <= 0) return;
  const deadline = Date.now() + graceMs;
  while (isProcessGroupAlive(pgid)) {
    if (Date.now() >= deadline) {
      try {
        process.kill(-pgid, "SIGKILL");
      } catch {
        // Process group already exited.
      }
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  const killDeadline = Date.now() + 500;
  while (isProcessGroupAlive(pgid) && Date.now() < killDeadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export function runCommandCapturing(
  command,
  args,
  { cwd, env, abortSignal, killGraceMs = 2_000 } = {},
) {
  return new Promise((resolve) => {
    if (abortSignal?.aborted) {
      const sig = typeof abortSignal.reason === "string" ? abortSignal.reason : "SIGTERM";
      resolve({ ok: false, code: null, signal: sig, output: "" });
      return;
    }
    // Own a process group on POSIX so cancellation stops descendants (e.g. vp/vite) before releasing locks.
    const child = NodeChildProcess.spawn(command, args, {
      cwd,
      env,
      detached: hostPlatform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let aborted = false;
    let sigkillTimer = null;
    const clearSigkillTimer = () => {
      if (sigkillTimer !== null) {
        clearTimeout(sigkillTimer);
        sigkillTimer = null;
      }
    };
    const onAbort = () => {
      aborted = true;
      const sig = typeof abortSignal.reason === "string" ? abortSignal.reason : "SIGTERM";
      killProcessTree(child, sig);
      // Escalate even if the direct child catches/ignores SIGTERM or SIGINT and never emits exit.
      if (sigkillTimer === null) {
        sigkillTimer = setTimeout(() => {
          sigkillTimer = null;
          killProcessTree(child, "SIGKILL");
        }, killGraceMs);
      }
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    let output = "";
    const onChunk = (stream, chunk) => {
      const text = chunk.toString("utf8");
      stream.write(text);
      output = appendBounded(output, text);
    };
    child.stdout.on("data", (chunk) => onChunk(process.stdout, chunk));
    child.stderr.on("data", (chunk) => onChunk(process.stderr, chunk));
    child.once("error", (error) => {
      clearSigkillTimer();
      abortSignal?.removeEventListener("abort", onAbort);
      const text = `${error instanceof Error ? error.stack || error.message : String(error)}\n`;
      process.stderr.write(text);
      output = appendBounded(output, text);
      resolve({ ok: false, code: 1, signal: null, output });
    });
    child.once("exit", (code, signal) => {
      clearSigkillTimer();
      abortSignal?.removeEventListener("abort", onAbort);
      const finalize = async () => {
        if (aborted || signal !== null) {
          const sig =
            signal ?? (typeof abortSignal?.reason === "string" ? abortSignal.reason : "SIGTERM");
          killProcessTree(child, sig);
          if (typeof child.pid === "number") {
            await waitForProcessGroupExit(child.pid, { graceMs: killGraceMs });
          }
        }
        resolve({
          ok: code === 0 && signal === null && !aborted,
          code,
          signal:
            signal ??
            (aborted && typeof abortSignal?.reason === "string" ? abortSignal.reason : null),
          output,
        });
      };
      void finalize();
    });
  });
}

function findExecutableOnPath(name, env) {
  for (const dir of (env.PATH ?? "").split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, name);
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return NodeFS.realpathSync(candidate);
    } catch {}
  }
  return null;
}

function resolveNodeGypPath(env) {
  // Not `bash -c "command -v pnpm"`: Node's stdio is a socketpair, so NixOS bash
  // treats it like sshd and sources ~/.bashrc, whose PATH (fnm/corepack) wins.
  const pnpmExe = findExecutableOnPath("pnpm", env);
  if (!pnpmExe) {
    throw new Error("Could not locate pnpm executable to resolve node-gyp.");
  }
  const pnpmRoot = NodePath.dirname(NodePath.dirname(pnpmExe));
  const nodeGyp = NodePath.join(
    pnpmRoot,
    "lib",
    "pnpm",
    "dist",
    "node_modules",
    "node-gyp",
    "bin",
    "node-gyp.js",
  );
  if (!NodeFS.existsSync(nodeGyp)) {
    throw new Error(`Could not locate node-gyp at ${nodeGyp}.`);
  }
  return nodeGyp;
}

async function runDefaultBuildSteps({
  repoRoot,
  stateDir,
  evaluation,
  env,
  platform,
  arch,
  abortSignal,
}) {
  let combinedOutput = "";
  // Record the pre-build inputs actually consumed so edits made mid-build remain dirty.
  const consumedInstallFingerprint = evaluation.installFingerprint;
  const consumedBuildFingerprint = evaluation.buildFingerprint;

  if (evaluation.needsInstall) {
    process.stderr.write(
      "[t3code-local] Lockfile or workspace manifests changed; running pnpm install…\n",
    );
    const result = await runCommandCapturing("pnpm", ["install", "--frozen-lockfile"], {
      cwd: repoRoot,
      env: { ...env, CI: "true" },
      abortSignal,
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "pnpm install",
        code: result.code,
        signal: result.signal,
        output: combinedOutput,
        error: summarizeErrorOutput(result.output, "pnpm install failed."),
      };
    }
  }

  // Always re-resolve node-pty after install so a version/store-path update rebuilds the new copy.
  const nodePtyDir = evaluation.needsInstall
    ? resolveNodePtyDir(repoRoot)
    : (evaluation.nodePtyDir ?? resolveNodePtyDir(repoRoot));
  if (evaluation.needsNodePtyRebuild) {
    if (!nodePtyDir) {
      return {
        ok: false,
        stage: "node-pty rebuild",
        output: combinedOutput,
        error: "Could not resolve node-pty package directory in apps/server.",
      };
    }
    process.stderr.write("[t3code-local] Native node-pty stamp changed; rebuilding node-pty…\n");
    let nodeGyp;
    try {
      nodeGyp = resolveNodeGypPath(env);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        stage: "node-pty rebuild",
        output: `${combinedOutput}\n${message}`,
        error: message,
      };
    }
    NodeFS.rmSync(NodePath.join(nodePtyDir, "build"), { recursive: true, force: true });
    const result = await runCommandCapturing(process.execPath, [nodeGyp, "rebuild"], {
      cwd: nodePtyDir,
      env,
      abortSignal,
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "node-pty rebuild",
        code: result.code,
        signal: result.signal,
        output: combinedOutput,
        error: summarizeErrorOutput(result.output, "node-pty native rebuild failed."),
      };
    }
  }

  if (evaluation.needsDesktopBuild) {
    process.stderr.write("[t3code-local] Source changes detected; running build:desktop…\n");
    const result = await runCommandCapturing("pnpm", ["exec", "vp", "run", "build:desktop"], {
      cwd: repoRoot,
      env,
      abortSignal,
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "build:desktop",
        code: result.code,
        signal: result.signal,
        output: combinedOutput,
        error: summarizeErrorOutput(result.output, "vp run build:desktop failed."),
      };
    }
  }

  // Native helper binaries short-circuit in-process in <1ms when up-to-date.
  try {
    ensureBrowserSecretBuilt();
    if (platform === "darwin") {
      ensureAppleSpeechBuilt();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      stage: "native helpers",
      output: appendBounded(combinedOutput, `${message}\n`),
      error: message,
    };
  }

  const postNodePty = computeNodePtyFingerprint(repoRoot, env, { platform, arch });
  writeBuildStamps(stateDir, {
    installFingerprint: consumedInstallFingerprint,
    nodePtyFingerprint: postNodePty.fingerprint,
    buildFingerprint: consumedBuildFingerprint,
  });

  return {
    ok: true,
    output: combinedOutput,
    buildFingerprint: consumedBuildFingerprint,
    nodePtyFingerprint: postNodePty.fingerprint,
    nodePtyDir: postNodePty.nodePtyDir,
  };
}

function createControlSocketServer(socketPath, onMessage) {
  return new Promise((resolve, reject) => {
    NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
    NodeFS.rmSync(socketPath, { force: true });

    const server = NodeNet.createServer((socket) => {
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          void Promise.resolve(onMessage(parsed)).then((reply) => {
            if (reply !== undefined && !socket.destroyed) {
              socket.write(`${JSON.stringify(reply)}\n`);
            }
          });
        }
      });
    });

    server.once("error", reject);
    server.listen(socketPath, () => {
      try {
        NodeFS.chmodSync(socketPath, 0o600);
      } catch {
        // Best-effort permission hardening.
      }
      resolve({
        socketPath,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              NodeFS.rmSync(socketPath, { force: true });
              done();
            });
          }),
      });
    });
  });
}

async function launchDefaultElectronAttempt({ env, electronArgs, extraRuntimeEnv, onOutput }) {
  const childEnv = await resolveElectronRuntimeEnvironment({
    ...env,
    [T3CODE_LOCAL_LAUNCH_ENV_KEEP]: "1",
    ...extraRuntimeEnv,
  });
  Object.assign(childEnv, resolveDesktopOzoneEnv(childEnv));
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const electronCommand = resolveElectronLaunchCommand([
    ...resolveDesktopOzoneArgs(childEnv),
    ".",
    ...electronArgs,
  ]);
  const child = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
    stdio: ["inherit", "pipe", "pipe"],
    cwd: desktopDir,
    env: childEnv,
  });
  child.stdout?.on("data", (chunk) => {
    process.stdout.write(chunk);
    onOutput(chunk.toString("utf8"));
  });
  child.stderr?.on("data", (chunk) => {
    process.stderr.write(chunk);
    onOutput(chunk.toString("utf8"));
  });
  return {
    kill: (signal) => {
      try {
        child.kill(signal);
      } catch {
        // Child may already have exited.
      }
    },
    waitForExit: () =>
      new Promise((resolve) => {
        child.once("error", (error) => {
          onOutput(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
          resolve({ code: 1, signal: null });
        });
        child.once("exit", (code, signal) => resolve({ code, signal }));
      }),
  };
}

async function launchDefaultTriageTerminal({
  repoRoot,
  stateDir,
  env,
  platform,
  logPath,
  summary,
}) {
  let terminalEnv = { ...env };
  try {
    terminalEnv = await resolveElectronRuntimeEnvironment({
      ...env,
      [T3CODE_LOCAL_LAUNCH_ENV_KEEP]: "1",
    });
  } catch {
    // Fall back to current environment if no pre-Nix snapshot exists.
  }

  const shellCommand = buildTriageShellCommand({
    repoRoot,
    nodePath: process.execPath,
    logPath,
    summary,
    baseDir: terminalEnv.T3CODE_HOME?.trim() || undefined,
  });
  const spec = resolveDefaultTerminalCommand({
    env: terminalEnv,
    platform,
    shellCommand,
    stateDir,
  });
  if (!spec) {
    process.stderr.write(
      `[t3code-local] No terminal emulator found to launch t3 triage automatically.\n` +
        `[t3code-local] Failure log: ${logPath}\n` +
        `[t3code-local] Run manually: t3 triage --log ${quoteShellArg(logPath)}\n`,
    );
    return { launched: false, spec: null };
  }

  process.stderr.write(
    `[t3code-local] Launching t3 triage in ${spec.command} (log: ${logPath})…\n`,
  );
  const child = NodeChildProcess.spawn(spec.command, spec.args, {
    cwd: repoRoot,
    env: terminalEnv,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return { launched: true, spec };
}

export async function runLocalDesktopSupervisor({
  repoRoot,
  stateDir = resolveLocalStateDir(repoRoot, process.env),
  electronArgs = [],
  env = process.env,
  platform = hostPlatform,
  arch = hostArch,
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  hooks = {},
} = {}) {
  const terminationController = new AbortController();
  const evaluate =
    hooks.evaluateBuildState ??
    (() => evaluateLocalBuildState({ repoRoot, stateDir, env, platform, arch }));
  const runBuild =
    hooks.runBuild ??
    ((evaluation) =>
      runDefaultBuildSteps({
        repoRoot,
        stateDir,
        evaluation,
        env,
        platform,
        arch,
        abortSignal: terminationController.signal,
      }));
  const snapshotGood =
    hooks.snapshotWorkingBuild ??
    ((input) => snapshotWorkingBuild({ repoRoot, stateDir, platform, arch, ...input }));
  const readLastGood = hooks.readLastGoodManifest ?? (() => readLastGoodManifest(stateDir));
  const restoreGood =
    hooks.restoreWorkingBuild ??
    (() => restoreWorkingBuild({ repoRoot, stateDir, platform, arch }));
  const launchElectron = hooks.launchElectron ?? launchDefaultElectronAttempt;
  const launchTriage =
    hooks.launchTriage ??
    ((input) =>
      launchDefaultTriageTerminal({
        repoRoot,
        stateDir,
        env,
        platform,
        logPath: input.logPath,
        summary: input.summary,
      }));
  const ensureNativeHelpers =
    hooks.ensureNativeHelpers ??
    (() => {
      ensureBrowserSecretBuilt();
      if (platform === "darwin") ensureAppleSpeechBuilt();
    });
  const writeLog =
    hooks.writeLogFile ?? ((prefix, content) => writeLogFile(stateDir, prefix, content));

  NodeFS.mkdirSync(stateDir, { recursive: true });
  const artifactLockPath = NodePath.join(stateDir, ARTIFACT_LOCK_FILENAME);
  const lockPollIntervalMs = hooks.lockPollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS;
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || stateDir;
  const socketPath = NodePath.join(
    runtimeDir,
    `t3code-local-sup-${process.pid}-${Date.now()}-${++supervisorInstanceCounter}.sock`,
  );

  let activeAttempt = null;
  let runningFingerprint = "";
  let runningNodePtyFingerprint = null;
  let runningNodePtyDir = null;
  let isRollbackAttempt = false;
  let rollbackInfo = null;
  let primaryFailureLogPath = null;
  let primaryFailureSummary = null;
  let prebuildInProgress = false;
  let startupBuildInProgress = false;
  let terminating = false;
  let terminationSignal = null;
  let controlServer = null;
  let ownsActiveSupervisorRecord = false;
  const terminationExitCode = () => exitCodeForSignal(terminationSignal ?? "SIGINT");

  // Serialize snapshot, rebuild, and restore operations in-process and across concurrent supervisors.
  let artifactOperationQueue = Promise.resolve();
  const withArtifactLock = (fn) => {
    const next = artifactOperationQueue.then(async () => {
      if (terminating || terminationController.signal.aborted) {
        throw new ArtifactLockAbortedError();
      }
      const release = await acquireCrossProcessLock(artifactLockPath, {
        abortSignal: terminationController.signal,
        pollIntervalMs: lockPollIntervalMs,
        onWait: hooks.onArtifactLockWait,
      });
      if (release === null) {
        throw new ArtifactLockAbortedError();
      }
      try {
        return await fn();
      } finally {
        await release();
      }
    });
    artifactOperationQueue = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  const handleTerminationSignal = (signal) => {
    terminating = true;
    terminationSignal = signal;
    if (!terminationController.signal.aborted) {
      terminationController.abort(signal);
    }
    activeAttempt?.kill(signal);
  };
  const registerSignals = hooks.registerSignals !== false;
  if (registerSignals) {
    process.on("SIGINT", handleTerminationSignal);
    process.on("SIGTERM", handleTerminationSignal);
  }

  const restoreLastGoodOrTriage = async ({ failureReason, logPath, extraLogDetails = "" }) => {
    if (terminating) return false;
    const lastGood = readLastGood();
    if (!lastGood) {
      const summary = `T3 Code failed to start (${failureReason}) and no previous working build snapshot is available.`;
      await launchTriage({ logPath, summary });
      return false;
    }
    process.stderr.write(
      `[t3code-local] ${failureReason}. Rolling back to last working build (${lastGood.buildFingerprint.slice(0, 12)})…\n`,
    );
    try {
      await withArtifactLock(() => restoreGood());
      isRollbackAttempt = true;
      runningFingerprint = lastGood.buildFingerprint;
      runningNodePtyFingerprint = lastGood.nodePtyFingerprint ?? null;
      rollbackInfo = { reason: failureReason, logPath };
      primaryFailureLogPath = logPath;
      primaryFailureSummary = failureReason;
      return true;
    } catch (restoreError) {
      if (restoreError instanceof ArtifactLockAbortedError || terminating) {
        return false;
      }
      const restoreMessage =
        restoreError instanceof Error ? restoreError.message : String(restoreError);
      const combinedLogPath = writeLog(
        "double-failure",
        [
          `Primary failure: ${failureReason}`,
          `Primary log: ${logPath}`,
          `Rollback restore error: ${restoreMessage}`,
          extraLogDetails,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      await launchTriage({
        logPath: combinedLogPath,
        summary: `T3 Code failed to start (${failureReason}) and restoring the previous build also failed (${restoreMessage}).`,
      });
      return false;
    }
  };

  try {
    // If another supervisor already hosts a healthy desktop from this checkout, hand off
    // directly to Electron's single-instance lock without rebuilding or rolling back dist/.
    const existingSupervisor = await probeActiveSupervisor(stateDir);
    if (existingSupervisor?.healthy) {
      if (existingSupervisor.building) {
        const release = await acquireCrossProcessLock(artifactLockPath, {
          abortSignal: terminationController.signal,
          pollIntervalMs: lockPollIntervalMs,
        });
        if (release === null || terminating) {
          return terminationExitCode();
        }
        await release();
      }
      if (terminating) {
        return terminationExitCode();
      }
      const attempt = await launchElectron({
        repoRoot,
        stateDir,
        env,
        electronArgs,
        extraRuntimeEnv: {},
        socketPath: null,
        isRollbackAttempt: false,
        buildFingerprint: existingSupervisor.runningFingerprint,
        onOutput: () => {},
      });
      activeAttempt = {
        healthy: false,
        markHealthy: () => {},
        recordReportedFailure: () => {},
        kill: (signal) => attempt.kill(signal),
      };
      const exit = await attempt.waitForExit();
      activeAttempt = null;
      if (terminating || isInterruptExit(exit)) {
        return resolveInterruptExitCode(exit, terminationSignal);
      }
      return exit.code ?? (exit.signal ? exitCodeForSignal(exit.signal) : 0);
    }

    controlServer = await createControlSocketServer(socketPath, async (message) => {
      if (!message || typeof message.type !== "string") return { ok: false };
      switch (message.type) {
        case "status": {
          return {
            ok: true,
            pid: process.pid,
            healthy: Boolean(activeAttempt?.healthy),
            building: prebuildInProgress || startupBuildInProgress,
            runningFingerprint,
          };
        }
        case "ready": {
          if (activeAttempt && !activeAttempt.healthy) {
            activeAttempt.markHealthy();
            if (controlServer !== null) {
              try {
                // Only the Electron instance holding the single-instance lock reaches ready;
                // always assert ownership here so a concurrent losing launch cannot clear it.
                writeActiveSupervisorRecord(stateDir, controlServer.socketPath);
                ownsActiveSupervisorRecord = true;
              } catch {
                // Best-effort active-supervisor registration.
              }
            }
            if (!isRollbackAttempt) {
              const snapshotBuildFp = runningFingerprint;
              const snapshotNodePtyFp = runningNodePtyFingerprint;
              const snapshotNodePtyDir = runningNodePtyDir;
              void withArtifactLock(async () => {
                const existing = readLastGood();
                if (
                  existing &&
                  existing.buildFingerprint === snapshotBuildFp &&
                  (existing.nodePtyFingerprint ?? null) === (snapshotNodePtyFp ?? null)
                ) {
                  return;
                }
                await snapshotGood({
                  buildFingerprint: snapshotBuildFp,
                  nodePtyFingerprint: snapshotNodePtyFp,
                  nodePtyDir: snapshotNodePtyDir,
                });
              }).catch((error) => {
                if (error instanceof ArtifactLockAbortedError) return;
                process.stderr.write(
                  `[t3code-local] Warning: could not snapshot working build: ${
                    error instanceof Error ? error.message : String(error)
                  }\n`,
                );
              });
            }
          }
          return { ok: true };
        }
        case "startup-failed": {
          if (activeAttempt) {
            activeAttempt.recordReportedFailure(
              typeof message.reason === "string"
                ? message.reason
                : "Desktop reported startup failure.",
              typeof message.output === "string" ? message.output : "",
            );
          }
          return { ok: true };
        }
        case "check-changes": {
          const current = evaluate();
          const changed =
            current.buildFingerprint !== runningFingerprint ||
            current.needsInstall ||
            current.needsNodePtyRebuild;
          return {
            ok: true,
            changed,
            runningFingerprint,
            currentFingerprint: current.buildFingerprint,
            needsInstall: current.needsInstall,
            needsNodePtyRebuild: current.needsNodePtyRebuild,
          };
        }
        case "rebuild-and-restart": {
          if (prebuildInProgress) {
            return { ok: false, busy: true, error: "A local rebuild is already in progress." };
          }
          prebuildInProgress = true;
          try {
            return await withArtifactLock(async () => {
              const current = evaluate();
              if (current.needsInstall || current.needsNodePtyRebuild) {
                return {
                  ok: true,
                  action: "restart",
                  deferredBuild: true,
                  nextFingerprint: current.buildFingerprint,
                };
              }
              if (current.needsDesktopBuild) {
                const buildResult = await runBuild(current);
                if (!buildResult.ok) {
                  if (terminating || isInterruptExit(buildResult)) {
                    return { ok: false, error: "Local rebuild was interrupted." };
                  }
                  const logPath = writeLog(
                    "build-failure",
                    `Stage: ${buildResult.stage ?? "build"}\nError: ${buildResult.error}\n\n${buildResult.output ?? ""}`,
                  );
                  // Keep the still-running app's on-disk bundles intact after a failed compile.
                  if (readLastGood()) {
                    await Promise.resolve(restoreGood()).catch(() => {});
                  }
                  return {
                    ok: false,
                    error: buildResult.error,
                    logPath,
                  };
                }
              }
              return {
                ok: true,
                action: "restart",
                deferredBuild: false,
                nextFingerprint: current.buildFingerprint,
              };
            });
          } catch (error) {
            if (error instanceof ArtifactLockAbortedError) {
              return { ok: false, error: "Supervisor is shutting down." };
            }
            throw error;
          } finally {
            prebuildInProgress = false;
          }
        }
        default:
          return { ok: false, error: `Unknown supervisor message type: ${message.type}` };
      }
    });

    if (!existingSupervisor) {
      ownsActiveSupervisorRecord = await claimActiveSupervisorRecord(
        stateDir,
        controlServer.socketPath,
      );
    }

    for (;;) {
      if (terminating) {
        return terminationExitCode();
      }
      if (!isRollbackAttempt) {
        let buildOutcome;
        try {
          buildOutcome = await withArtifactLock(async () => {
            startupBuildInProgress = true;
            try {
              const evaluation = evaluate();
              const needsWork =
                evaluation.needsInstall ||
                evaluation.needsNodePtyRebuild ||
                evaluation.needsDesktopBuild;

              if (!needsWork) {
                // Fast path: verify native helpers in-process (<1ms when up-to-date) and launch immediately.
                try {
                  await ensureNativeHelpers();
                } catch (error) {
                  return {
                    ok: false,
                    kind: "native-helpers",
                    error: error instanceof Error ? error.message : String(error),
                  };
                }
                return {
                  ok: true,
                  buildFingerprint: evaluation.buildFingerprint,
                  nodePtyFingerprint: evaluation.nodePtyFingerprint,
                  nodePtyDir: evaluation.nodePtyDir,
                };
              }

              const buildResult = await runBuild(evaluation);
              if (buildResult.ok) {
                return {
                  ok: true,
                  buildFingerprint: buildResult.buildFingerprint ?? evaluation.buildFingerprint,
                  nodePtyFingerprint:
                    buildResult.nodePtyFingerprint ?? evaluation.nodePtyFingerprint,
                  nodePtyDir: buildResult.nodePtyDir ?? evaluation.nodePtyDir,
                };
              }
              return {
                ok: false,
                kind: "build",
                buildResult,
              };
            } finally {
              startupBuildInProgress = false;
            }
          });
        } catch (error) {
          if (error instanceof ArtifactLockAbortedError || terminating) {
            return terminationExitCode();
          }
          throw error;
        }

        if (terminating) {
          return terminationExitCode();
        }

        if (buildOutcome.ok) {
          runningFingerprint = buildOutcome.buildFingerprint;
          runningNodePtyFingerprint = buildOutcome.nodePtyFingerprint;
          runningNodePtyDir = buildOutcome.nodePtyDir;
        } else if (buildOutcome.kind === "native-helpers") {
          const summary = `Build failed (native helpers): ${buildOutcome.error}`;
          const logPath = writeLog("build-failure", `${summary}\n`);
          const rolledBack = await restoreLastGoodOrTriage({
            failureReason: summary,
            logPath,
          });
          if (terminating) return terminationExitCode();
          if (!rolledBack) return 1;
        } else {
          const { buildResult } = buildOutcome;
          if (isInterruptExit(buildResult)) {
            return resolveInterruptExitCode(buildResult, terminationSignal);
          }
          const summary = `Build failed (${buildResult.stage ?? "build"}): ${buildResult.error}`;
          const logPath = writeLog("build-failure", `${summary}\n\n${buildResult.output ?? ""}`);
          const rolledBack = await restoreLastGoodOrTriage({
            failureReason: summary,
            logPath,
          });
          if (terminating) return terminationExitCode();
          if (!rolledBack) return 1;
        }
      }

      if (terminating) {
        return terminationExitCode();
      }

      let attemptOutput = "";
      let reportedReason = null;
      let reportedOutput = "";
      let healthy = false;
      let timedOut = false;
      let timeoutHandle = null;

      const extraRuntimeEnv = {
        T3CODE_LOCAL_SUPERVISED: "1",
        T3CODE_LOCAL_REPO: repoRoot,
        T3CODE_LOCAL_BUILD_FINGERPRINT: runningFingerprint,
        T3CODE_LOCAL_SUPERVISOR_SOCKET: controlServer.socketPath,
        ...(rollbackInfo
          ? {
              T3CODE_LOCAL_ROLLBACK_REASON: rollbackInfo.reason,
              T3CODE_LOCAL_ROLLBACK_LOG_PATH: rollbackInfo.logPath,
            }
          : {}),
      };

      const attempt = await launchElectron({
        repoRoot,
        stateDir,
        env,
        electronArgs,
        extraRuntimeEnv,
        socketPath: controlServer.socketPath,
        isRollbackAttempt,
        buildFingerprint: runningFingerprint,
        onOutput: (chunk) => {
          attemptOutput = appendBounded(attemptOutput, chunk);
        },
      });

      const markHealthy = () => {
        healthy = true;
        if (timeoutHandle !== null) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
      };

      activeAttempt = {
        get healthy() {
          return healthy;
        },
        markHealthy,
        recordReportedFailure: (reason, output) => {
          reportedReason = reason;
          reportedOutput = output;
        },
        kill: (signal) => attempt.kill(signal),
      };

      if (startupTimeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          if (!healthy) {
            timedOut = true;
            attempt.kill("SIGTERM");
          }
        }, startupTimeoutMs);
        timeoutHandle.unref?.();
      }

      const exit = await attempt.waitForExit();
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      activeAttempt = null;

      if (terminating) {
        return resolveInterruptExitCode(exit, terminationSignal);
      }

      if (exit.code === LOCAL_RESTART_EXIT_CODE) {
        isRollbackAttempt = false;
        rollbackInfo = null;
        primaryFailureLogPath = null;
        primaryFailureSummary = null;
        continue;
      }

      if (healthy || (exit.code === 0 && exit.signal === null && !timedOut && !reportedReason)) {
        return exit.code ?? 0;
      }

      if (!timedOut && !reportedReason && isInterruptExit(exit)) {
        return resolveInterruptExitCode(exit);
      }

      // Electron exited before reporting healthy (or timed out during startup).
      const failureReason = timedOut
        ? `Desktop did not become ready within ${Math.round(startupTimeoutMs / 1000)}s.`
        : reportedReason ||
          (exit.signal
            ? `Desktop exited with signal ${exit.signal} before becoming ready.`
            : `Desktop exited with code ${String(exit.code)} before becoming ready.`);
      const logSections = [
        `Attempt: ${isRollbackAttempt ? "rollback" : "primary"}`,
        `Build fingerprint: ${runningFingerprint}`,
        `Reason: ${failureReason}`,
        reportedOutput ? `\n--- Reported failure output ---\n${reportedOutput}` : "",
        attemptOutput ? `\n--- Process output ---\n${attemptOutput}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const logPath = writeLog(
        isRollbackAttempt ? "rollback-failure" : "startup-failure",
        `${logSections}\n`,
      );

      if (!isRollbackAttempt) {
        const rolledBack = await restoreLastGoodOrTriage({
          failureReason,
          logPath,
          extraLogDetails: logSections,
        });
        if (terminating) return terminationExitCode();
        if (rolledBack) continue;
        return 1;
      }

      // The rollback attempt also failed.
      const combinedSummary = `T3 Code failed to start (${primaryFailureSummary ?? "primary build failed"}) and the rolled-back previous build also failed (${failureReason}).`;
      const combinedLogPath = writeLog(
        "double-failure",
        [
          combinedSummary,
          primaryFailureLogPath ? `Primary failure log: ${primaryFailureLogPath}` : "",
          `Rollback failure log: ${logPath}`,
          "",
          logSections,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      await launchTriage({ logPath: combinedLogPath, summary: combinedSummary });
      return 1;
    }
  } finally {
    await artifactOperationQueue.catch(() => {});
    if (registerSignals) {
      process.off("SIGINT", handleTerminationSignal);
      process.off("SIGTERM", handleTerminationSignal);
    }
    if (controlServer !== null) {
      if (ownsActiveSupervisorRecord) {
        removeActiveSupervisorRecord(stateDir, controlServer.socketPath);
      }
      await controlServer.close();
    }
  }
}

const scriptPath = NodeURL.fileURLToPath(import.meta.url);
const isEntrypoint =
  process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === scriptPath;
if (isEntrypoint) {
  const [repoRoot, ...electronArgs] = process.argv.slice(2);
  if (!repoRoot || !NodePath.isAbsolute(repoRoot)) {
    process.stderr.write(`usage: ${process.argv[1]} REPO_ROOT [ELECTRON_ARGS...]\n`);
    process.exit(2);
  }
  const exitCode = await runLocalDesktopSupervisor({ repoRoot, electronArgs });
  process.exit(exitCode);
}
