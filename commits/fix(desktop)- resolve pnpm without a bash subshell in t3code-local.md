# fix(desktop): resolve pnpm without a bash subshell in t3code-local

## Goal

NixOS bash sources `~/.bashrc` when stdin is a socket, as it is for Node child processes, so `bash -c 'command -v pnpm'` picked fnm's corepack shim. node-gyp was then missing and every launch rolled back to the last-good build.

## Included Changes

- `scripts/local-desktop-supervisor.mjs` resolves pnpm by walking `PATH` directly instead of spawning a bash subshell.

## Validation Coverage

- `t3code-local` on NixOS builds and starts the current checkout instead of rolling back.
