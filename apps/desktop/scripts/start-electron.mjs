import * as NodeChildProcess from "node:child_process";

import { ensureAppleSpeechBuilt } from "./build-apple-speech.mjs";
import { ensureBrowserSecretBuilt } from "./build-browser-secret.mjs";
import { desktopDir, resolveElectronLaunchCommand } from "./electron-launcher.mjs";
import { resolveElectronRuntimeEnvironment } from "./launch-environment.mjs";
import { resolveDesktopOzoneArgs, resolveDesktopOzoneEnv } from "./runtime-args.mjs";

ensureBrowserSecretBuilt();
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher script has no Effect runtime.
if (process.platform === "darwin") {
  ensureAppleSpeechBuilt();
}

const childEnv = await resolveElectronRuntimeEnvironment(process.env);
Object.assign(childEnv, resolveDesktopOzoneEnv(childEnv));
delete childEnv.ELECTRON_RUN_AS_NODE;

// "." starts the package entry (boot.cjs); trailing arguments carry t3code:// URLs from the
// desktop entry's %U.
const electronCommand = resolveElectronLaunchCommand([
  ...resolveDesktopOzoneArgs(childEnv),
  ".",
  ...process.argv.slice(2),
]);
const child = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
  stdio: "inherit",
  cwd: desktopDir,
  env: childEnv,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
