import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone local launcher helper has no Effect runtime.
const hostPlatform = process.platform;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone local launcher helper has no Effect runtime.
const hostArch = process.arch;

export const LOCAL_STAMP_VERSION = 1;

export const BUILD_INPUT_PATHS = [
  "apps/desktop",
  "apps/server",
  "apps/web",
  "packages",
  "native",
  "scripts/lib",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "tsconfig.base.json",
  "vite.config.ts",
];

export const REQUIRED_BUILD_OUTPUTS = [
  "apps/desktop/dist-electron/boot.cjs",
  "apps/desktop/dist-electron/main.cjs",
  "apps/desktop/dist-electron/preload.cjs",
  "apps/server/dist/bin.mjs",
  "apps/server/dist/client/index.html",
  "apps/web/dist/index.html",
];

const IGNORED_PATH_SEGMENTS = new Set([
  ".git",
  ".t3",
  ".turbo",
  ".vite-plus",
  ".electron-runtime",
  "__tests__",
  "dist",
  "dist-electron",
  "node_modules",
  "release",
]);

const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?[jt]sx?$/i;

export function shouldIgnoreBuildInputPath(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (!normalized) return true;
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (IGNORED_PATH_SEGMENTS.has(segment)) return true;
  }
  if (normalized.startsWith("native/browser-secret/build/")) return true;
  if (normalized.startsWith("native/apple-speech/build/")) return true;
  const basename = segments.at(-1) ?? "";
  if (TEST_FILE_PATTERN.test(basename)) return true;
  return false;
}

export function resolveLocalStateDir(repoRoot, env = process.env) {
  const override = env.T3CODE_LOCAL_STATE_DIR?.trim();
  if (override) return NodePath.resolve(override);
  let canonicalRepoRoot = NodePath.resolve(repoRoot);
  try {
    canonicalRepoRoot = NodeFS.realpathSync(canonicalRepoRoot);
  } catch {
    // Keep resolved path when realpath is unavailable.
  }
  const cacheRoot = env.XDG_CACHE_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".cache");
  const slug =
    NodePath.basename(canonicalRepoRoot)
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "checkout";
  const hash = NodeCrypto.createHash("sha256").update(canonicalRepoRoot).digest("hex").slice(0, 12);
  return NodePath.join(cacheRoot, "t3code", "local-build-state", `${slug}-${hash}`);
}

function hashFileContent(hasher, filePath) {
  try {
    const stat = NodeFS.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      hasher.update("SYMLINK\0");
      hasher.update(NodeFS.readlinkSync(filePath));
      hasher.update("\0");
      return;
    }
    if (stat.isFile()) {
      hasher.update("FILE\0");
      hasher.update(NodeFS.readFileSync(filePath));
      hasher.update("\0");
      return;
    }
    hasher.update("OTHER\0");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      hasher.update("DELETED\0");
      return;
    }
    throw error;
  }
}

function walkDirectorySorted(repoRoot, relativeDir, outFiles) {
  const fullDir = NodePath.join(repoRoot, relativeDir);
  let entries;
  try {
    entries = NodeFS.readdirSync(fullDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (shouldIgnoreBuildInputPath(rel)) continue;
    if (entry.isDirectory()) {
      walkDirectorySorted(repoRoot, rel, outFiles);
    } else {
      outFiles.push(rel);
    }
  }
}

function listWorkspacePackageJsons(repoRoot) {
  const results = [];
  for (const rootFile of ["pnpm-lock.yaml", "package.json", "pnpm-workspace.yaml"]) {
    const fullPath = NodePath.join(repoRoot, rootFile);
    if (NodeFS.existsSync(fullPath)) results.push(rootFile);
  }
  for (const container of ["apps", "packages"]) {
    const containerPath = NodePath.join(repoRoot, container);
    let entries;
    try {
      entries = NodeFS.readdirSync(containerPath, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const rel = `${container}/${entry.name}/package.json`;
      if (NodeFS.existsSync(NodePath.join(repoRoot, rel))) {
        results.push(rel);
      }
    }
  }
  return results;
}

export function computeInstallFingerprint(repoRoot) {
  const hasher = NodeCrypto.createHash("sha256");
  hasher.update(`install-v${LOCAL_STAMP_VERSION}\0`);
  for (const rel of listWorkspacePackageJsons(repoRoot)) {
    hasher.update(rel);
    hasher.update("\0");
    hashFileContent(hasher, NodePath.join(repoRoot, rel));
  }
  const hasModulesManifest = NodeFS.existsSync(
    NodePath.join(repoRoot, "node_modules", ".modules.yaml"),
  );
  return {
    fingerprint: hasher.digest("hex"),
    hasModulesManifest,
  };
}

export function resolveNodePtyDir(repoRoot) {
  const serverPkg = NodePath.join(repoRoot, "apps", "server", "package.json");
  if (!NodeFS.existsSync(serverPkg)) return null;
  try {
    const requireFromServer = NodeModule.createRequire(serverPkg);
    return NodePath.dirname(requireFromServer.resolve("node-pty/package.json"));
  } catch {
    return null;
  }
}

export function computeNodePtyFingerprint(
  repoRoot,
  env = process.env,
  { platform = hostPlatform, arch = hostArch, nodeModulesAbi = process.versions.modules } = {},
) {
  const nodePtyDir = resolveNodePtyDir(repoRoot);
  if (!nodePtyDir) {
    return {
      nodePtyDir: null,
      binaryPath: null,
      hasBinary: false,
      fingerprint: null,
    };
  }
  const binaryPath = NodePath.join(nodePtyDir, "build", "Release", "pty.node");
  const hasBinary = NodeFS.existsSync(binaryPath);
  let version = "unknown";
  try {
    const pkg = JSON.parse(NodeFS.readFileSync(NodePath.join(nodePtyDir, "package.json"), "utf8"));
    if (typeof pkg.version === "string") version = pkg.version;
  } catch {
    // Keep fallback version when unreadable.
  }
  const hasher = NodeCrypto.createHash("sha256");
  hasher.update(`node-pty-v${LOCAL_STAMP_VERSION}\0`);
  hasher.update(`version=${version}\0`);
  hasher.update(`platform=${platform}\0`);
  hasher.update(`arch=${arch}\0`);
  hasher.update(`nodedir=${env.npm_config_nodedir ?? ""}\0`);
  hasher.update(`electron=${env.T3CODE_DESKTOP_ELECTRON_PATH ?? ""}\0`);
  hasher.update(`abi=${env.npm_config_nodedir ? "electron-headers" : nodeModulesAbi}\0`);
  return {
    nodePtyDir,
    binaryPath,
    hasBinary,
    fingerprint: hasher.digest("hex"),
  };
}

function parseGitStatusPorcelainZ(buffer) {
  const entries = [];
  let offset = 0;
  while (offset < buffer.length) {
    const nul = buffer.indexOf(0, offset);
    if (nul === -1) break;
    const record = buffer.subarray(offset, nul).toString("utf8");
    offset = nul + 1;
    if (record.length < 4) continue;
    const status = record.slice(0, 2);
    const filePath = record.slice(3);
    // Renames/copies emit an additional NUL-terminated source path entry.
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      const nextNul = buffer.indexOf(0, offset);
      offset = nextNul === -1 ? buffer.length : nextNul + 1;
    }
    entries.push({ status, path: filePath });
  }
  return entries;
}

export function computeBuildFingerprint(
  repoRoot,
  { platform = hostPlatform, arch = hostArch } = {},
) {
  const existingInputs = BUILD_INPUT_PATHS.filter((rel) =>
    NodeFS.existsSync(NodePath.join(repoRoot, rel)),
  );
  const hasher = NodeCrypto.createHash("sha256");
  hasher.update(`build-v${LOCAL_STAMP_VERSION}\0platform=${platform}\0arch=${arch}\0`);

  const hasGit = NodeFS.existsSync(NodePath.join(repoRoot, ".git"));
  if (hasGit && existingInputs.length > 0) {
    const lsTree = NodeChildProcess.spawnSync(
      "git",
      ["-C", repoRoot, "ls-tree", "-z", "HEAD", "--", ...existingInputs],
      { maxBuffer: 8 * 1024 * 1024 },
    );
    const status = NodeChildProcess.spawnSync(
      "git",
      [
        "-C",
        repoRoot,
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
        "-z",
        "--",
        ...existingInputs,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    if (lsTree.status === 0 && status.status === 0) {
      hasher.update("GIT-TREE\0");
      hasher.update(lsTree.stdout);
      hasher.update("\0GIT-STATUS\0");

      const entries = parseGitStatusPorcelainZ(status.stdout).sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
      for (const entry of entries) {
        const normalized = entry.path.replaceAll("\\", "/");
        if (shouldIgnoreBuildInputPath(normalized)) continue;
        if (normalized.endsWith("/")) {
          const nested = [];
          walkDirectorySorted(repoRoot, normalized.slice(0, -1), nested);
          for (const nestedRel of nested) {
            hasher.update(`${entry.status}\0${nestedRel}\0`);
            hashFileContent(hasher, NodePath.join(repoRoot, nestedRel));
          }
          continue;
        }
        hasher.update(`${entry.status}\0${normalized}\0`);
        hashFileContent(hasher, NodePath.join(repoRoot, normalized));
      }
      return hasher.digest("hex");
    }
  }

  // Fallback for non-git checkouts or repos without HEAD commits yet.
  hasher.update("FS-WALK\0");
  const files = [];
  for (const input of existingInputs) {
    const full = NodePath.join(repoRoot, input);
    let stat;
    try {
      stat = NodeFS.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      walkDirectorySorted(repoRoot, input, files);
    } else if (!shouldIgnoreBuildInputPath(input)) {
      files.push(input);
    }
  }
  files.sort();
  for (const rel of files) {
    hasher.update(rel);
    hasher.update("\0");
    hashFileContent(hasher, NodePath.join(repoRoot, rel));
  }
  return hasher.digest("hex");
}

export function hasRequiredBuildOutputs(repoRoot) {
  for (const rel of REQUIRED_BUILD_OUTPUTS) {
    const full = NodePath.join(repoRoot, rel);
    try {
      if (!NodeFS.statSync(full).isFile()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function readBuildStamps(stateDir) {
  const stampPath = NodePath.join(stateDir, "stamps.json");
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(stampPath, "utf8"));
    if (parsed && parsed.version === LOCAL_STAMP_VERSION) {
      return {
        version: LOCAL_STAMP_VERSION,
        installFingerprint:
          typeof parsed.installFingerprint === "string" ? parsed.installFingerprint : null,
        nodePtyFingerprint:
          typeof parsed.nodePtyFingerprint === "string" ? parsed.nodePtyFingerprint : null,
        buildFingerprint:
          typeof parsed.buildFingerprint === "string" ? parsed.buildFingerprint : null,
      };
    }
  } catch {
    // Missing or invalid stamp file forces fresh computation.
  }
  return null;
}

export function writeBuildStamps(stateDir, stamps) {
  NodeFS.mkdirSync(stateDir, { recursive: true });
  const stampPath = NodePath.join(stateDir, "stamps.json");
  const tempPath = `${stampPath}.${process.pid}.tmp`;
  NodeFS.writeFileSync(
    tempPath,
    `${JSON.stringify({ version: LOCAL_STAMP_VERSION, ...stamps }, null, 2)}\n`,
  );
  NodeFS.renameSync(tempPath, stampPath);
}

export function evaluateLocalBuildState({
  repoRoot,
  stateDir,
  env = process.env,
  platform = hostPlatform,
  arch = hostArch,
}) {
  const stamps = readBuildStamps(stateDir);
  const install = computeInstallFingerprint(repoRoot);
  const nodePty = computeNodePtyFingerprint(repoRoot, env, { platform, arch });
  const buildFingerprint = computeBuildFingerprint(repoRoot, { platform, arch });
  const outputsPresent = hasRequiredBuildOutputs(repoRoot);

  const needsInstall =
    !install.hasModulesManifest ||
    stamps === null ||
    stamps.installFingerprint !== install.fingerprint;
  const needsNodePtyRebuild =
    needsInstall ||
    !nodePty.hasBinary ||
    nodePty.fingerprint === null ||
    stamps === null ||
    stamps.nodePtyFingerprint !== nodePty.fingerprint;
  const needsDesktopBuild =
    needsInstall ||
    !outputsPresent ||
    stamps === null ||
    stamps.buildFingerprint !== buildFingerprint;

  return {
    installFingerprint: install.fingerprint,
    nodePtyFingerprint: nodePty.fingerprint,
    buildFingerprint,
    nodePtyDir: nodePty.nodePtyDir,
    nodePtyBinaryPath: nodePty.binaryPath,
    hasModulesManifest: install.hasModulesManifest,
    hasNodePtyBinary: nodePty.hasBinary,
    outputsPresent,
    needsInstall,
    needsNodePtyRebuild,
    needsDesktopBuild,
    stamps,
  };
}
