// oxlint-disable effecttsgo/node-builtin-import -- Build tooling runs the compiler and writes the distributable package.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import effectPackage from "effect/package.json" with { type: "json" };
import packageJson from "../package.json" with { type: "json" };

// Bundling the inferred Effect schemas expands them repeatedly and exhausts the
// declaration bundler's heap. Preserve native compiler declarations instead.
// Upstream ships no `tsc`; its compiler is effect-tsgo (TypeScript 7).
for (const config of ["tsconfig.build.json", "tsconfig.contracts.json"]) {
  NodeChildProcess.execFileSync(
    process.execPath,
    [
      NodeURL.fileURLToPath(new URL("./bin/vp", import.meta.resolve("vite-plus/package.json"))),
      "exec",
      "effect-tsgo",
      "tsrs",
      "-p",
      config,
    ],
    { stdio: "inherit" },
  );
}

// Publish from dist so unversioned private workspace dev dependencies never
// appear in the tarball. All of their runtime code is already bundled.
await NodeFSP.copyFile("README.md", "dist/README.md");
await NodeFSP.copyFile("../../LICENSE", "dist/LICENSE");
await NodeFSP.copyFile(
  new URL("./LICENSE", import.meta.resolve("effect/package.json")),
  "dist/LICENSE-effect",
);
await NodeFSP.copyFile("../shared/node_modules/jose/LICENSE.md", "dist/LICENSE-jose");
await NodeFSP.writeFile(
  "dist/package.json",
  JSON.stringify(
    {
      name: packageJson.name,
      version: packageJson.version,
      description: packageJson.description,
      license: packageJson.license,
      repository: packageJson.repository,
      publishConfig: { access: packageJson.publishConfig.access },
      type: "module",
      exports: {
        ".": { types: "./index.d.ts", import: "./index.js" },
        "./react": { types: "./react.d.ts", import: "./react.js" },
        "./style.css": "./style.css",
        "./contracts": { types: "./contracts.d.ts", import: "./contracts.js" },
      },
      dependencies: { effect: effectPackage.version },
      peerDependencies: packageJson.peerDependencies,
      peerDependenciesMeta: packageJson.peerDependenciesMeta,
      engines: packageJson.engines,
    },
    null,
    2,
  ) + "\n",
);
for (const file of await NodeFSP.readdir("dist", { recursive: true })) {
  if (!file.endsWith(".d.ts")) continue;
  const path = NodePath.join("dist", file);
  const contents = await NodeFSP.readFile(path, "utf8");
  await NodeFSP.writeFile(
    path,
    contents
      // Only module specifiers: service keys such as "@t3tools/contracts/relay/..." stay as written.
      .replace(/((?:from\s+|import\()")@t3tools\/contracts\/([^"]+)"/g, '$1./contracts/$2.js"')
      .replace(/((?:from\s+|import\()"\.[^"]+)\.ts"/g, '$1.js"'),
  );
}
