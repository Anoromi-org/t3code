import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  evaluateLocalBuildState,
  REQUIRED_BUILD_OUTPUTS,
  writeBuildStamps,
} from "./local-desktop-fingerprint.mjs";
import {
  acquireCrossProcessLock,
  ACTIVE_SUPERVISOR_FILENAME,
  ARTIFACT_LOCK_FILENAME,
  buildTriageShellCommand,
  LOCAL_RESTART_EXIT_CODE,
  LOCAL_STARTUP_FAILURE_EXIT_CODE,
  readLastGoodManifest,
  resolveDefaultTerminalCommand,
  restoreWorkingBuild,
  runCommandCapturing,
  runLocalDesktopSupervisor,
  snapshotWorkingBuild,
} from "./local-desktop-supervisor.mjs";

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

async function createCheckoutFixture({ withGit = false } = {}) {
  const repoRoot = await makeTempDir("t3code-local-repo-");
  const stateDir = await makeTempDir("t3code-local-state-");

  const files = {
    "package.json": JSON.stringify({ name: "fixture", private: true }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
    "tsconfig.json": "{}\n",
    "node_modules/.modules.yaml": "hoistPattern: []\n",
    "apps/desktop/package.json": JSON.stringify({ name: "@t3tools/desktop" }),
    "apps/desktop/src/main.ts": "export const version = 1;\n",
    "apps/server/package.json": JSON.stringify({ name: "t3" }),
    "apps/server/src/index.ts": "export const server = 1;\n",
    "apps/server/node_modules/node-pty/package.json": JSON.stringify({
      name: "node-pty",
      version: "1.2.0-beta.15",
    }),
    "apps/server/node_modules/node-pty/build/Release/pty.node": "pty-v1",
    "apps/web/package.json": JSON.stringify({ name: "@t3tools/web" }),
    "apps/web/src/App.tsx": "export const App = () => 'v1';\n",
    "packages/contracts/package.json": JSON.stringify({ name: "@t3tools/contracts" }),
    "packages/contracts/src/index.ts": "export const contract = 1;\n",
  };
  for (const outputRel of REQUIRED_BUILD_OUTPUTS) {
    files[outputRel] = `built:${outputRel}:v1\n`;
  }

  for (const [rel, content] of Object.entries(files)) {
    const full = NodePath.join(repoRoot, rel);
    await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
    await NodeFSP.writeFile(full, content);
  }

  if (withGit) {
    const git = (args) =>
      NodeChildProcess.execFileSync("git", ["-C", repoRoot, ...args], {
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
    git(["init"]);
    git(["add", "-A"]);
    git(["commit", "-m", "initial"]);
  }

  return { repoRoot, stateDir };
}

function sendControlMessage(socketPath, payload) {
  return new Promise((resolve, reject) => {
    const socket = NodeNet.createConnection({ path: socketPath });
    let buffer = "";
    socket.setEncoding("utf8");
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      socket.end();
      resolve(JSON.parse(buffer.slice(0, newline)));
    });
  });
}

describe("local desktop fingerprinting", () => {
  it("skips install, node-pty rebuild, and desktop build when stamps and outputs match", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture({ withGit: true });
    const env = {
      npm_config_nodedir: "/nix/store/electron-headers-44",
      T3CODE_DESKTOP_ELECTRON_PATH: "/nix/store/electron-44/bin/t3code-electron",
    };

    const initial = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(initial.needsInstall).toBe(true);
    expect(initial.needsNodePtyRebuild).toBe(true);
    expect(initial.needsDesktopBuild).toBe(true);

    writeBuildStamps(stateDir, {
      installFingerprint: initial.installFingerprint,
      nodePtyFingerprint: initial.nodePtyFingerprint,
      buildFingerprint: initial.buildFingerprint,
    });

    const cached = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(cached.needsInstall).toBe(false);
    expect(cached.needsNodePtyRebuild).toBe(false);
    expect(cached.needsDesktopBuild).toBe(false);

    // Editing a test file must not invalidate the desktop build stamp.
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "apps/web/src/App.test.tsx"),
      "export const testOnly = true;\n",
    );
    const afterTestEdit = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(afterTestEdit.needsDesktopBuild).toBe(false);
  });

  it("invalidates selectively when lockfile, native ABI, source files, or outputs change", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture({ withGit: true });
    const env = {
      npm_config_nodedir: "/nix/store/electron-headers-44",
      T3CODE_DESKTOP_ELECTRON_PATH: "/nix/store/electron-44/bin/t3code-electron",
    };

    const baseline = evaluateLocalBuildState({ repoRoot, stateDir, env });
    writeBuildStamps(stateDir, {
      installFingerprint: baseline.installFingerprint,
      nodePtyFingerprint: baseline.nodePtyFingerprint,
      buildFingerprint: baseline.buildFingerprint,
    });

    // Source edit invalidates only the desktop build.
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "apps/web/src/App.tsx"),
      "export const App = () => 'v2';\n",
    );
    const afterSourceEdit = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(afterSourceEdit.needsInstall).toBe(false);
    expect(afterSourceEdit.needsNodePtyRebuild).toBe(false);
    expect(afterSourceEdit.needsDesktopBuild).toBe(true);
    expect(afterSourceEdit.buildFingerprint).not.toBe(baseline.buildFingerprint);

    // Shared Vite build helper edits under scripts/lib also invalidate the desktop build.
    writeBuildStamps(stateDir, {
      installFingerprint: afterSourceEdit.installFingerprint,
      nodePtyFingerprint: afterSourceEdit.nodePtyFingerprint,
      buildFingerprint: afterSourceEdit.buildFingerprint,
    });
    await NodeFSP.mkdir(NodePath.join(repoRoot, "scripts/lib"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "scripts/lib/public-config.ts"),
      "export const cfg = 2;\n",
    );
    const afterHelperEdit = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(afterHelperEdit.needsDesktopBuild).toBe(true);
    expect(afterHelperEdit.buildFingerprint).not.toBe(afterSourceEdit.buildFingerprint);

    // Electron headers change invalidates node-pty rebuild.
    const afterAbiChange = evaluateLocalBuildState({
      repoRoot,
      stateDir,
      env: { ...env, npm_config_nodedir: "/nix/store/electron-headers-45" },
    });
    expect(afterAbiChange.needsNodePtyRebuild).toBe(true);
    expect(afterAbiChange.needsInstall).toBe(false);

    // Lockfile change invalidates install (and transitively rebuild + build).
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n# changed\n",
    );
    const afterLockfileEdit = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(afterLockfileEdit.needsInstall).toBe(true);
    expect(afterLockfileEdit.needsNodePtyRebuild).toBe(true);
    expect(afterLockfileEdit.needsDesktopBuild).toBe(true);

    // Restoring stamps then deleting a required output invalidates desktop build.
    writeBuildStamps(stateDir, {
      installFingerprint: afterLockfileEdit.installFingerprint,
      nodePtyFingerprint: afterLockfileEdit.nodePtyFingerprint,
      buildFingerprint: afterLockfileEdit.buildFingerprint,
    });
    await NodeFSP.rm(NodePath.join(repoRoot, "apps/desktop/dist-electron/main.cjs"));
    const afterMissingOutput = evaluateLocalBuildState({ repoRoot, stateDir, env });
    expect(afterMissingOutput.needsInstall).toBe(false);
    expect(afterMissingOutput.needsDesktopBuild).toBe(true);
  });
});

describe("working build snapshot and restore", () => {
  it("snapshots working artifacts and restores them along with matching build stamps", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();

    const manifest = await snapshotWorkingBuild({
      repoRoot,
      stateDir,
      buildFingerprint: "fp-good-1",
      nodePtyFingerprint: "pty-good-1",
    });
    expect(manifest.buildFingerprint).toBe("fp-good-1");
    expect(readLastGoodManifest(stateDir)?.buildFingerprint).toBe("fp-good-1");

    // Corrupt current outputs and stamps.
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "apps/desktop/dist-electron/main.cjs"),
      "broken-bundle\n",
    );
    await NodeFSP.writeFile(
      NodePath.join(repoRoot, "apps/server/node_modules/node-pty/build/Release/pty.node"),
      "broken-pty",
    );
    writeBuildStamps(stateDir, {
      installFingerprint: "inst-1",
      nodePtyFingerprint: "pty-broken",
      buildFingerprint: "fp-broken",
    });

    const restored = await restoreWorkingBuild({ repoRoot, stateDir });
    expect(restored?.buildFingerprint).toBe("fp-good-1");
    expect(
      await NodeFSP.readFile(
        NodePath.join(repoRoot, "apps/desktop/dist-electron/main.cjs"),
        "utf8",
      ),
    ).toBe("built:apps/desktop/dist-electron/main.cjs:v1\n");
    expect(
      await NodeFSP.readFile(
        NodePath.join(repoRoot, "apps/server/node_modules/node-pty/build/Release/pty.node"),
        "utf8",
      ),
    ).toBe("pty-v1");
  });
});

describe("local desktop supervisor state machine", () => {
  it("snapshots a healthy start, rebuilds on restart request, and boots the new build", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    let currentFingerprint = "fp-v1";
    let needsDesktopBuild = false;
    const snapshots = [];
    const builds = [];
    const launches = [];
    const triages = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: currentFingerprint,
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild,
        }),
        runBuild: async (evaluation) => {
          builds.push(evaluation.buildFingerprint);
          needsDesktopBuild = false;
          return { ok: true, buildFingerprint: evaluation.buildFingerprint };
        },
        snapshotWorkingBuild: async (input) => {
          snapshots.push(input.buildFingerprint);
          return { buildFingerprint: input.buildFingerprint };
        },
        readLastGoodManifest: () =>
          snapshots.length > 0 ? { buildFingerprint: snapshots.at(-1) } : null,
        restoreWorkingBuild: async () => ({ buildFingerprint: snapshots.at(-1) }),
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({ socketPath, buildFingerprint, extraRuntimeEnv }) => {
          launches.push({ buildFingerprint, extraRuntimeEnv });
          const attemptIndex = launches.length;
          return {
            kill: () => {},
            waitForExit: async () => {
              await sendControlMessage(socketPath, {
                type: "ready",
                pid: 1000 + attemptIndex,
                fingerprint: buildFingerprint,
              });
              if (attemptIndex === 1) {
                currentFingerprint = "fp-v2";
                needsDesktopBuild = true;
                const check = await sendControlMessage(socketPath, { type: "check-changes" });
                expect(check.changed).toBe(true);
                const rebuild = await sendControlMessage(socketPath, {
                  type: "rebuild-and-restart",
                });
                expect(rebuild).toMatchObject({ ok: true, action: "restart" });
                return { code: LOCAL_RESTART_EXIT_CODE, signal: null };
              }
              return { code: 0, signal: null };
            },
          };
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(launches.map((l) => l.buildFingerprint)).toEqual(["fp-v1", "fp-v2"]);
    expect(builds).toEqual(["fp-v2"]);
    expect(snapshots).toEqual(["fp-v1", "fp-v2"]);
    expect(triages).toEqual([]);
  });

  it("keeps the running app alive and restores last-good when pre-restart compilation fails", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    let restoredCount = 0;
    const launches = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: launches.length === 0 ? "fp-v1" : "fp-bad-compile",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: launches.length > 0,
        }),
        runBuild: async () => ({
          ok: false,
          stage: "build:desktop",
          error: "TS2322: Type string is not assignable to number",
          output: "src/App.tsx:10: error TS2322",
        }),
        snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-v1" }),
        readLastGoodManifest: () => ({ buildFingerprint: "fp-v1" }),
        restoreWorkingBuild: async () => {
          restoredCount += 1;
          return { buildFingerprint: "fp-v1" };
        },
        launchTriage: async () => {
          throw new Error("should not launch triage when running app stays alive");
        },
        launchElectron: async ({ socketPath, buildFingerprint }) => {
          launches.push(buildFingerprint);
          return {
            kill: () => {},
            waitForExit: async () => {
              await sendControlMessage(socketPath, {
                type: "ready",
                pid: 1001,
                fingerprint: buildFingerprint,
              });
              const rebuild = await sendControlMessage(socketPath, {
                type: "rebuild-and-restart",
              });
              expect(rebuild.ok).toBe(false);
              expect(rebuild.error).toContain("TS2322");
              expect(NodeFS.existsSync(rebuild.logPath)).toBe(true);
              return { code: 0, signal: null };
            },
          };
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(launches).toEqual(["fp-v1"]);
    expect(restoredCount).toBe(1);
  });

  it("rolls back automatically when a newly built launch fails before readiness", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    let restoredCount = 0;
    const launches = [];
    const triages = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-broken-v2",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: false,
        }),
        readLastGoodManifest: () => ({
          buildFingerprint: "fp-good-v1",
          nodePtyFingerprint: "pty-1",
        }),
        restoreWorkingBuild: async () => {
          restoredCount += 1;
          return { buildFingerprint: "fp-good-v1" };
        },
        snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-good-v1" }),
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({
          socketPath,
          buildFingerprint,
          isRollbackAttempt,
          extraRuntimeEnv,
          onOutput,
        }) => {
          launches.push({ buildFingerprint, isRollbackAttempt, extraRuntimeEnv });
          return {
            kill: () => {},
            waitForExit: async () => {
              if (!isRollbackAttempt) {
                onOutput("SyntaxError: unexpected token in main.cjs\n");
                await sendControlMessage(socketPath, {
                  type: "startup-failed",
                  reason: "Main process crashed during bootstrap",
                  output: "SyntaxError: unexpected token in main.cjs",
                });
                return { code: LOCAL_STARTUP_FAILURE_EXIT_CODE, signal: null };
              }
              await sendControlMessage(socketPath, {
                type: "ready",
                pid: 2002,
                fingerprint: buildFingerprint,
              });
              return { code: 0, signal: null };
            },
          };
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(restoredCount).toBe(1);
    expect(launches).toHaveLength(2);
    expect(launches[0]?.isRollbackAttempt).toBe(false);
    expect(launches[1]?.isRollbackAttempt).toBe(true);
    expect(launches[1]?.buildFingerprint).toBe("fp-good-v1");
    expect(launches[1]?.extraRuntimeEnv.T3CODE_LOCAL_ROLLBACK_REASON).toContain(
      "Main process crashed",
    );
    expect(launches[1]?.extraRuntimeEnv.T3CODE_LOCAL_ROLLBACK_LOG_PATH).toBeTruthy();
    expect(NodeFS.existsSync(launches[1].extraRuntimeEnv.T3CODE_LOCAL_ROLLBACK_LOG_PATH)).toBe(
      true,
    );
    expect(triages).toEqual([]);
  });

  it("spawns t3 triage with crash log context when both primary and rolled-back builds fail", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    const triages = [];
    const launches = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-v2",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: false,
        }),
        readLastGoodManifest: () => ({
          buildFingerprint: "fp-v1",
          nodePtyFingerprint: "pty-1",
        }),
        restoreWorkingBuild: async () => ({ buildFingerprint: "fp-v1" }),
        snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-v1" }),
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({ isRollbackAttempt, onOutput }) => {
          launches.push({ isRollbackAttempt });
          return {
            kill: () => {},
            waitForExit: async () => {
              onOutput(isRollbackAttempt ? "Rollback DB locked\n" : "Primary crash\n");
              return { code: 1, signal: null };
            },
          };
        },
      },
    });

    expect(exitCode).toBe(1);
    expect(launches).toEqual([{ isRollbackAttempt: false }, { isRollbackAttempt: true }]);
    expect(triages).toHaveLength(1);
    expect(triages[0]?.summary).toContain("rolled-back previous build also failed");
    expect(NodeFS.existsSync(triages[0].logPath)).toBe(true);
    const logContent = await NodeFSP.readFile(triages[0].logPath, "utf8");
    expect(logContent).toContain("Rollback DB locked");
  });

  it("launches t3 triage when initial build fails and restoring last-good throws", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    const triages = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-broken",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: true,
        }),
        runBuild: async () => ({
          ok: false,
          stage: "build:desktop",
          error: "rolldown failed",
          output: "rolldown failed",
        }),
        readLastGoodManifest: () => ({ buildFingerprint: "fp-good" }),
        restoreWorkingBuild: async () => {
          throw new Error("corrupt snapshot");
        },
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async () => {
          throw new Error("should not launch electron when restore fails");
        },
      },
    });

    expect(exitCode).toBe(1);
    expect(triages).toHaveLength(1);
    expect(triages[0]?.summary).toContain("restoring the previous build also failed");
    expect(NodeFS.existsSync(triages[0].logPath)).toBe(true);
  });

  it.each([
    { name: "exit code 130", exit: { code: 130, signal: null }, expectedExitCode: 130 },
    { name: "exit code 143", exit: { code: 143, signal: null }, expectedExitCode: 143 },
    { name: "SIGINT", exit: { code: null, signal: "SIGINT" }, expectedExitCode: 130 },
    { name: "SIGTERM", exit: { code: null, signal: "SIGTERM" }, expectedExitCode: 143 },
  ])(
    "exits cleanly without rollback or triage on $name before readiness",
    async ({ exit, expectedExitCode }) => {
      const { repoRoot, stateDir } = await createCheckoutFixture();
      let restoredCount = 0;
      const launches = [];
      const triages = [];

      const exitCode = await runLocalDesktopSupervisor({
        repoRoot,
        stateDir,
        startupTimeoutMs: 5_000,
        hooks: {
          registerSignals: false,
          ensureNativeHelpers: () => {},
          evaluateBuildState: () => ({
            installFingerprint: "inst-1",
            nodePtyFingerprint: "pty-1",
            buildFingerprint: "fp-v2",
            nodePtyDir: null,
            needsInstall: false,
            needsNodePtyRebuild: false,
            needsDesktopBuild: false,
          }),
          readLastGoodManifest: () => ({
            buildFingerprint: "fp-v1",
            nodePtyFingerprint: "pty-1",
          }),
          restoreWorkingBuild: async () => {
            restoredCount += 1;
            return { buildFingerprint: "fp-v1" };
          },
          launchTriage: async (input) => {
            triages.push(input);
          },
          launchElectron: async ({ isRollbackAttempt }) => {
            launches.push({ isRollbackAttempt });
            return {
              kill: () => {},
              waitForExit: async () => exit,
            };
          },
        },
      });

      expect(exitCode).toBe(expectedExitCode);
      expect(launches).toEqual([{ isRollbackAttempt: false }]);
      expect(restoredCount).toBe(0);
      expect(triages).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(stateDir, "logs"))).toBe(false);
    },
  );

  it("still rolls back when startup times out and the supervisor terminates Electron with SIGTERM", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    let restoredCount = 0;
    const launches = [];
    const triages = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 25,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-hung-v2",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: false,
        }),
        readLastGoodManifest: () => ({
          buildFingerprint: "fp-good-v1",
          nodePtyFingerprint: "pty-1",
        }),
        restoreWorkingBuild: async () => {
          restoredCount += 1;
          return { buildFingerprint: "fp-good-v1" };
        },
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({ socketPath, buildFingerprint, isRollbackAttempt }) => {
          launches.push({ buildFingerprint, isRollbackAttempt });
          if (!isRollbackAttempt) {
            const exited = Promise.withResolvers();
            return {
              kill: (signal) => exited.resolve({ code: null, signal }),
              waitForExit: () => exited.promise,
            };
          }
          return {
            kill: () => {},
            waitForExit: async () => {
              await sendControlMessage(socketPath, {
                type: "ready",
                pid: 3001,
                fingerprint: buildFingerprint,
              });
              return { code: 0, signal: null };
            },
          };
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(restoredCount).toBe(1);
    expect(launches).toEqual([
      { buildFingerprint: "fp-hung-v2", isRollbackAttempt: false },
      { buildFingerprint: "fp-good-v1", isRollbackAttempt: true },
    ]);
    expect(triages).toEqual([]);
  });

  it("exits cleanly without rollback or triage when a startup build is interrupted", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    let restoredCount = 0;
    const triages = [];

    const exitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-v2",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: true,
        }),
        runBuild: async () => ({
          ok: false,
          stage: "build:desktop",
          code: null,
          signal: "SIGINT",
          error: "interrupted",
          output: "",
        }),
        readLastGoodManifest: () => ({ buildFingerprint: "fp-v1" }),
        restoreWorkingBuild: async () => {
          restoredCount += 1;
          return { buildFingerprint: "fp-v1" };
        },
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async () => {
          throw new Error("should not launch electron after interrupted build");
        },
      },
    });

    expect(exitCode).toBe(130);
    expect(restoredCount).toBe(0);
    expect(triages).toEqual([]);
  });

  it("hands off a second t3code-local launch cleanly while a healthy supervised desktop is running", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    const primaryReady = Promise.withResolvers();
    const releasePrimary = Promise.withResolvers();
    const primaryBuilds = [];
    const secondaryBuilds = [];
    const secondaryLaunches = [];
    const triages = [];

    const primaryPromise = runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        registerSignals: false,
        lockPollIntervalMs: 10,
        ensureNativeHelpers: () => {},
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-v1",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: false,
        }),
        runBuild: async (evaluation) => {
          primaryBuilds.push(evaluation.buildFingerprint);
          return { ok: true, buildFingerprint: evaluation.buildFingerprint };
        },
        snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-v1" }),
        readLastGoodManifest: () => ({ buildFingerprint: "fp-v1" }),
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({ socketPath, buildFingerprint }) => ({
          kill: () => {},
          waitForExit: async () => {
            await sendControlMessage(socketPath, {
              type: "ready",
              pid: 4001,
              fingerprint: buildFingerprint,
            });
            primaryReady.resolve();
            await releasePrimary.promise;
            return { code: 0, signal: null };
          },
        }),
      },
    });

    await primaryReady.promise;

    // Simulate dirty sources while the primary desktop is already running: the second
    // supervisor must not rebuild or mutate dist/ under the live app.
    const secondaryExitCode = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      electronArgs: ["t3code://threads/env-1/thread-1"],
      hooks: {
        registerSignals: false,
        lockPollIntervalMs: 10,
        ensureNativeHelpers: () => {
          throw new Error("secondary handoff should not run native helper checks");
        },
        evaluateBuildState: () => ({
          installFingerprint: "inst-1",
          nodePtyFingerprint: "pty-1",
          buildFingerprint: "fp-v2-dirty",
          nodePtyDir: null,
          needsInstall: false,
          needsNodePtyRebuild: false,
          needsDesktopBuild: true,
        }),
        runBuild: async (evaluation) => {
          secondaryBuilds.push(evaluation.buildFingerprint);
          return { ok: true, buildFingerprint: evaluation.buildFingerprint };
        },
        restoreWorkingBuild: async () => {
          throw new Error("secondary handoff must never restore last-good");
        },
        launchTriage: async (input) => {
          triages.push(input);
        },
        launchElectron: async ({ electronArgs, extraRuntimeEnv, socketPath }) => {
          secondaryLaunches.push({ electronArgs, extraRuntimeEnv, socketPath });
          return {
            kill: () => {},
            waitForExit: async () => ({ code: 0, signal: null }),
          };
        },
      },
    });

    releasePrimary.resolve();
    const primaryExitCode = await primaryPromise;

    expect(secondaryExitCode).toBe(0);
    expect(primaryExitCode).toBe(0);
    expect(primaryBuilds).toEqual([]);
    expect(secondaryBuilds).toEqual([]);
    expect(secondaryLaunches).toEqual([
      {
        electronArgs: ["t3code://threads/env-1/thread-1"],
        extraRuntimeEnv: {},
        socketPath: null,
      },
    ]);
    expect(triages).toEqual([]);
  });

  it("serializes concurrent startup builds across supervisors and reclaims stale artifact locks", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();

    // Seed a stale artifact lock from an already-exited PID to prove stale reclamation works.
    const deadChild = NodeChildProcess.spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    expect(deadChild.pid).toBeGreaterThan(0);
    await NodeFSP.writeFile(
      NodePath.join(stateDir, ARTIFACT_LOCK_FILENAME),
      `${JSON.stringify({ pid: deadChild.pid, token: "stale-token", acquiredAt: 0 })}\n`,
    );

    const releaseStaleTest = await acquireCrossProcessLock(
      NodePath.join(stateDir, ARTIFACT_LOCK_FILENAME),
      { pollIntervalMs: 10 },
    );
    expect(releaseStaleTest).not.toBeNull();
    await releaseStaleTest();

    let needsDesktopBuild = true;
    let activeBuilds = 0;
    let maxConcurrentBuilds = 0;
    let buildCount = 0;
    const firstBuildStarted = Promise.withResolvers();
    const allowFirstBuildFinish = Promise.withResolvers();

    const makeHooks = () => ({
      registerSignals: false,
      lockPollIntervalMs: 10,
      ensureNativeHelpers: () => {},
      evaluateBuildState: () => ({
        installFingerprint: "inst-1",
        nodePtyFingerprint: "pty-1",
        buildFingerprint: "fp-v2",
        nodePtyDir: null,
        needsInstall: false,
        needsNodePtyRebuild: false,
        needsDesktopBuild,
      }),
      runBuild: async (evaluation) => {
        buildCount += 1;
        activeBuilds += 1;
        maxConcurrentBuilds = Math.max(maxConcurrentBuilds, activeBuilds);
        firstBuildStarted.resolve();
        await allowFirstBuildFinish.promise;
        needsDesktopBuild = false;
        activeBuilds -= 1;
        return { ok: true, buildFingerprint: evaluation.buildFingerprint };
      },
      snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-v2" }),
      readLastGoodManifest: () => null,
      launchTriage: async () => {
        throw new Error("should not launch triage during serialized builds");
      },
      launchElectron: async () => ({
        kill: () => {},
        waitForExit: async () => ({ code: 0, signal: null }),
      }),
    });

    const first = runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: makeHooks(),
    });
    await firstBuildStarted.promise;

    const secondWaitingOnLock = Promise.withResolvers();
    const second = runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        ...makeHooks(),
        onArtifactLockWait: () => secondWaitingOnLock.resolve(),
      },
    });

    await secondWaitingOnLock.promise;
    expect(activeBuilds).toBe(1);
    expect(buildCount).toBe(1);

    allowFirstBuildFinish.resolve();
    const [firstExit, secondExit] = await Promise.all([first, second]);

    expect(firstExit).toBe(0);
    expect(secondExit).toBe(0);
    expect(maxConcurrentBuilds).toBe(1);
    expect(buildCount).toBe(1);
  });

  it("keeps a standalone waiter process alive while polling a held artifact lock", async () => {
    const stateDir = await makeTempDir("t3code-lock-waiter-");
    const lockPath = NodePath.join(stateDir, ARTIFACT_LOCK_FILENAME);
    const release = await acquireCrossProcessLock(lockPath, { pollIntervalMs: 10 });
    expect(release).not.toBeNull();

    const supervisorModuleUrl = NodeURL.pathToFileURL(
      NodePath.resolve(
        NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
        "local-desktop-supervisor.mjs",
      ),
    ).href;
    const child = NodeChildProcess.spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          `import { acquireCrossProcessLock } from ${JSON.stringify(supervisorModuleUrl)};`,
          `const release = await acquireCrossProcessLock(${JSON.stringify(lockPath)}, {`,
          `  pollIntervalMs: 10,`,
          `  onWait: () => process.stdout.write("waiting\\n"),`,
          `});`,
          `if (!release) process.exit(2);`,
          `await release();`,
          `process.stdout.write("acquired\\n");`,
        ].join("\n"),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    const waiting = Promise.withResolvers();
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("waiting\n")) waiting.resolve();
    });
    const exited = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    await waiting.promise;
    await release();
    const result = await exited;
    expect(result).toEqual({ code: 0, signal: null });
    expect(stdout).toContain("acquired\n");
  });

  // oxlint-disable-next-line t3code/no-global-process-runtime -- POSIX process-group teardown only applies off Windows in this standalone script test.
  it.skipIf(NodeOS.platform() === "win32")(
    "terminates build command descendants before resolving on abort",
    async () => {
      const tempDir = await makeTempDir("t3code-build-tree-");
      const controller = new AbortController();
      const grandchildReady = Promise.withResolvers();
      const readySocketPath = NodePath.join(tempDir, "grandchild.sock");
      const readyServer = NodeNet.createServer((socket) => {
        let data = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
          data += chunk;
          const newline = data.indexOf("\n");
          if (newline === -1) return;
          grandchildReady.resolve(Number(data.slice(0, newline).trim()));
          socket.end();
        });
      });
      await new Promise((resolve) => readyServer.listen(readySocketPath, resolve));

      try {
        const commandPromise = runCommandCapturing(
          process.execPath,
          [
            "-e",
            [
              `const cp = require("node:child_process");`,
              `const net = require("node:net");`,
              `const grandchild = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });`,
              `const sock = net.createConnection(${JSON.stringify(readySocketPath)}, () => sock.end(String(grandchild.pid) + "\\n"));`,
              `setInterval(() => {}, 1000);`,
            ].join("\n"),
          ],
          { cwd: tempDir, env: process.env, abortSignal: controller.signal },
        );

        const grandchildPid = await grandchildReady.promise;
        expect(grandchildPid).toBeGreaterThan(0);

        controller.abort("SIGTERM");
        const result = await commandPromise;
        expect(result.ok).toBe(false);
        expect(result.signal).toBe("SIGTERM");

        let grandchildStillAlive = true;
        try {
          process.kill(grandchildPid, 0);
        } catch {
          grandchildStillAlive = false;
        }
        expect(grandchildStillAlive).toBe(false);
      } finally {
        await new Promise((resolve) => readyServer.close(resolve));
      }
    },
  );

  // oxlint-disable-next-line t3code/no-global-process-runtime -- POSIX signal trapping only applies off Windows in this standalone script test.
  it.skipIf(NodeOS.platform() === "win32")(
    "escalates to SIGKILL on abort when a build command ignores SIGTERM",
    async () => {
      const tempDir = await makeTempDir("t3code-build-sigkill-");
      const controller = new AbortController();
      const childReady = Promise.withResolvers();
      const readySocketPath = NodePath.join(tempDir, "ready.sock");
      const readyServer = NodeNet.createServer((socket) => {
        socket.once("data", () => {
          childReady.resolve();
          socket.end();
        });
      });
      await new Promise((resolve) => readyServer.listen(readySocketPath, resolve));

      try {
        const commandPromise = runCommandCapturing(
          process.execPath,
          [
            "-e",
            [
              `const net = require("node:net");`,
              `process.on("SIGTERM", () => {});`,
              `const sock = net.createConnection(${JSON.stringify(readySocketPath)}, () => sock.end("ready\\n"));`,
              `setInterval(() => {}, 1000);`,
            ].join("\n"),
          ],
          { cwd: tempDir, env: process.env, abortSignal: controller.signal, killGraceMs: 50 },
        );

        await childReady.promise;
        controller.abort("SIGTERM");
        const result = await commandPromise;
        expect(result.ok).toBe(false);
        expect(result.signal).toBe("SIGKILL");
      } finally {
        await new Promise((resolve) => readyServer.close(resolve));
      }
    },
  );

  it("retains active-supervisor registration for the healthy primary across concurrent cold starts", async () => {
    const { repoRoot, stateDir } = await createCheckoutFixture();
    const primaryReady = Promise.withResolvers();
    const releasePrimary = Promise.withResolvers();
    const baseHooks = {
      registerSignals: false,
      lockPollIntervalMs: 10,
      ensureNativeHelpers: () => {},
      evaluateBuildState: () => ({
        installFingerprint: "inst-1",
        nodePtyFingerprint: "pty-1",
        buildFingerprint: "fp-v1",
        nodePtyDir: null,
        needsInstall: false,
        needsNodePtyRebuild: false,
        needsDesktopBuild: false,
      }),
      snapshotWorkingBuild: async () => ({ buildFingerprint: "fp-v1" }),
      readLastGoodManifest: () => ({ buildFingerprint: "fp-v1" }),
      launchTriage: async () => {
        throw new Error("should not launch triage during concurrent cold starts");
      },
    };

    const primary = runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        ...baseHooks,
        launchElectron: async ({ socketPath, buildFingerprint }) => ({
          kill: () => {},
          waitForExit: async () => {
            await sendControlMessage(socketPath, {
              type: "ready",
              pid: 5001,
              fingerprint: buildFingerprint,
            });
            primaryReady.resolve();
            await releasePrimary.promise;
            return { code: 0, signal: null };
          },
        }),
      },
    });
    const secondary = runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        ...baseHooks,
        launchElectron: async () => ({
          kill: () => {},
          waitForExit: async () => {
            await primaryReady.promise;
            return { code: 0, signal: null };
          },
        }),
      },
    });

    expect(await secondary).toBe(0);
    expect(NodeFS.existsSync(NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME))).toBe(true);

    // A third launch while primary is still running must take the healthy handoff path.
    const tertiaryLaunches = [];
    const tertiaryExit = await runLocalDesktopSupervisor({
      repoRoot,
      stateDir,
      startupTimeoutMs: 5_000,
      hooks: {
        ...baseHooks,
        runBuild: async () => {
          throw new Error("tertiary handoff must not rebuild");
        },
        launchElectron: async ({ socketPath }) => {
          tertiaryLaunches.push({ socketPath });
          return {
            kill: () => {},
            waitForExit: async () => ({ code: 0, signal: null }),
          };
        },
      },
    });
    expect(tertiaryExit).toBe(0);
    expect(tertiaryLaunches).toEqual([{ socketPath: null }]);

    releasePrimary.resolve();
    expect(await primary).toBe(0);
    expect(NodeFS.existsSync(NodePath.join(stateDir, ACTIVE_SUPERVISOR_FILENAME))).toBe(false);
  });
});

describe("default terminal triage launcher resolution", () => {
  it("prefers $TERMINAL and wraps ghostty with hyprnav on Hyprland", () => {
    const spec = resolveDefaultTerminalCommand({
      env: { TERMINAL: "ghostty", HYPRLAND_INSTANCE_SIGNATURE: "sig-1" },
      platform: "linux",
      commandAvailable: (cmd) => cmd === "ghostty" || cmd === "hyprnav",
      shellCommand: "echo triage",
    });
    expect(spec).toEqual({
      command: "hyprnav",
      args: [
        "spawn",
        "--print-workspace-id",
        "rand",
        "--",
        "ghostty",
        "-e",
        "bash",
        "-lc",
        "echo triage",
      ],
    });
  });

  it("falls back through standard Linux terminals when $TERMINAL is unset", () => {
    const spec = resolveDefaultTerminalCommand({
      env: {},
      platform: "linux",
      commandAvailable: (cmd) => cmd === "kitty",
      shellCommand: "echo triage",
    });
    expect(spec).toEqual({
      command: "kitty",
      args: ["--", "bash", "-lc", "echo triage"],
    });
  });

  it("builds a triage shell command that passes --log and --summary", () => {
    const cmd = buildTriageShellCommand({
      repoRoot: "/home/user/t3code",
      nodePath: "/usr/bin/node",
      logPath: "/tmp/crash.log",
      summary: "Both builds failed",
    });
    expect(cmd).toContain("'triage' '--log' '/tmp/crash.log' '--summary' 'Both builds failed'");
  });
});
