import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Native compilation only runs on the actual Linux host.
const hostPlatform = process.platform;

const scriptPath = NodeURL.fileURLToPath(import.meta.url);

export function ensureBrowserSecretBuilt({ output: customOutput, arch = hostArch } = {}) {
  if (hostPlatform !== "linux") return;
  const machine = { x64: 62, arm64: 183 }[arch];
  if (machine === undefined) throw new Error(`Unsupported Linux architecture: ${arch}`);
  const root = NodeURL.fileURLToPath(new URL("../../../native/browser-secret/", import.meta.url));
  const source = NodePath.resolve(root, "main.c");
  const output = customOutput ?? NodePath.resolve(root, "build", arch, "t3-browser-secret");
  const matchesArchitecture = (file) => {
    const fd = NodeFS.openSync(file, "r");
    try {
      const header = Buffer.alloc(20);
      if (NodeFS.readSync(fd, header, 0, 20, 0) < 20) return false;
      return header.toString("hex", 0, 6) === "7f454c460201" && header.readUInt16LE(18) === machine;
    } finally {
      NodeFS.closeSync(fd);
    }
  };
  let current = false;
  try {
    current =
      NodeFS.statSync(output).mtimeMs >=
        Math.max(NodeFS.statSync(source).mtimeMs, NodeFS.statSync(scriptPath).mtimeMs) &&
      matchesArchitecture(output);
  } catch {}
  if (!current) {
    let flags;
    try {
      flags = NodeChildProcess.execFileSync("pkg-config", ["--cflags", "--libs", "libsecret-1"], {
        encoding: "utf8",
      })
        .trim()
        .split(/\s+/);
    } catch (cause) {
      throw new Error(
        "Building the Linux browser import helper requires pkg-config and libsecret development headers (Ubuntu/Debian: libsecret-1-dev).",
        { cause },
      );
    }
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    try {
      NodeChildProcess.execFileSync(
        process.env.CC || "cc",
        ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", source, "-o", temporary, ...flags],
        { stdio: "inherit" },
      );
      if (!matchesArchitecture(temporary))
        throw new Error(`C compiler did not produce a Linux ${arch} executable.`);
      NodeFS.renameSync(temporary, output);
    } finally {
      NodeFS.rmSync(temporary, { force: true });
    }
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === scriptPath;
if (isEntrypoint) {
  const { values } = NodeUtil.parseArgs({
    options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
  });
  ensureBrowserSecretBuilt(values);
}
