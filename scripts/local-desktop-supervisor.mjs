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
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone supervisor script has no Effect runtime.
const hostPlatform = process.platform;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone supervisor script has no Effect runtime.
const hostArch = process.arch;
const DEFAULT_STARTUP_TIMEOUT_MS = 90_000;
const MAX_CAPTURED_OUTPUT_BYTES = 128 * 1024;
const MAX_RETAINED_LOGS = 20;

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

function runCommandCapturing(command, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onChunk = (stream, chunk) => {
      const text = chunk.toString("utf8");
      stream.write(text);
      output = appendBounded(output, text);
    };
    child.stdout.on("data", (chunk) => onChunk(process.stdout, chunk));
    child.stderr.on("data", (chunk) => onChunk(process.stderr, chunk));
    child.once("error", (error) => {
      const text = `${error instanceof Error ? error.stack || error.message : String(error)}\n`;
      process.stderr.write(text);
      output = appendBounded(output, text);
      resolve({ ok: false, code: 1, output });
    });
    child.once("exit", (code, signal) => {
      resolve({
        ok: code === 0 && signal === null,
        code: code ?? (signal ? 1 : 0),
        signal,
        output,
      });
    });
  });
}

function resolveNodeGypPath(env) {
  const whichPnpm = NodeChildProcess.spawnSync("bash", ["-c", 'readlink -f "$(command -v pnpm)"'], {
    env,
    encoding: "utf8",
  });
  const pnpmExe = whichPnpm.stdout?.trim();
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

async function runDefaultBuildSteps({ repoRoot, stateDir, evaluation, env, platform, arch }) {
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
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "pnpm install",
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
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "node-pty rebuild",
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
    });
    combinedOutput = appendBounded(combinedOutput, result.output);
    if (!result.ok) {
      return {
        ok: false,
        stage: "build:desktop",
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
  const evaluate =
    hooks.evaluateBuildState ??
    (() => evaluateLocalBuildState({ repoRoot, stateDir, env, platform, arch }));
  const runBuild =
    hooks.runBuild ??
    ((evaluation) => runDefaultBuildSteps({ repoRoot, stateDir, evaluation, env, platform, arch }));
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
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || stateDir;
  const socketPath = NodePath.join(
    runtimeDir,
    `t3code-local-sup-${process.pid}-${Date.now()}.sock`,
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
  let terminating = false;
  // Serialize snapshot, rebuild, and restore operations so async snapshots never race dist edits.
  let artifactOperationQueue = Promise.resolve();
  const withArtifactLock = (fn) => {
    const next = artifactOperationQueue.then(fn, fn);
    artifactOperationQueue = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  const restoreLastGoodOrTriage = async ({ failureReason, logPath, extraLogDetails = "" }) => {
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

  const controlServer = await createControlSocketServer(socketPath, async (message) => {
    if (!message || typeof message.type !== "string") return { ok: false };
    switch (message.type) {
      case "ready": {
        if (activeAttempt && !activeAttempt.healthy) {
          activeAttempt.markHealthy();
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
        } finally {
          prebuildInProgress = false;
        }
      }
      default:
        return { ok: false, error: `Unknown supervisor message type: ${message.type}` };
    }
  });

  const handleTerminationSignal = (signal) => {
    terminating = true;
    activeAttempt?.kill(signal);
  };
  const registerSignals = hooks.registerSignals !== false;
  if (registerSignals) {
    process.on("SIGINT", handleTerminationSignal);
    process.on("SIGTERM", handleTerminationSignal);
  }

  try {
    for (;;) {
      if (!isRollbackAttempt) {
        const evaluation = evaluate();
        const needsWork =
          evaluation.needsInstall || evaluation.needsNodePtyRebuild || evaluation.needsDesktopBuild;

        if (!needsWork) {
          // Fast path: verify native helpers in-process (<1ms when up-to-date) and launch immediately.
          let nativeError = null;
          try {
            await withArtifactLock(() => ensureNativeHelpers());
          } catch (error) {
            nativeError = error instanceof Error ? error.message : String(error);
          }
          if (nativeError !== null) {
            const summary = `Build failed (native helpers): ${nativeError}`;
            const logPath = writeLog("build-failure", `${summary}\n`);
            const rolledBack = await restoreLastGoodOrTriage({
              failureReason: summary,
              logPath,
            });
            if (!rolledBack) return 1;
          } else {
            runningFingerprint = evaluation.buildFingerprint;
            runningNodePtyFingerprint = evaluation.nodePtyFingerprint;
            runningNodePtyDir = evaluation.nodePtyDir;
          }
        } else {
          const buildResult = await withArtifactLock(() => runBuild(evaluation));
          if (buildResult.ok) {
            runningFingerprint = buildResult.buildFingerprint ?? evaluation.buildFingerprint;
            runningNodePtyFingerprint =
              buildResult.nodePtyFingerprint ?? evaluation.nodePtyFingerprint;
            runningNodePtyDir = buildResult.nodePtyDir ?? evaluation.nodePtyDir;
          } else {
            const summary = `Build failed (${buildResult.stage ?? "build"}): ${buildResult.error}`;
            const logPath = writeLog("build-failure", `${summary}\n\n${buildResult.output ?? ""}`);
            const rolledBack = await restoreLastGoodOrTriage({
              failureReason: summary,
              logPath,
            });
            if (!rolledBack) return 1;
          }
        }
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
        return exit.code ?? 0;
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
    await controlServer.close();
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
