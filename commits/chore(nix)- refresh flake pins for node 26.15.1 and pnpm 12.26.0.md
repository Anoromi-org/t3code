# chore(nix): refresh flake pins for node 26.15.1 and pnpm 12.26.0

## Goal

The repo now requires node 26.15.1 and pnpm 12.26.0. The stale flake pin made NixOS shells and the
`/etc/nixos` desktop package resolve older toolchains, so `t3code-local` fell back to an old build.

## Included Changes

- `flake.lock`: nixpkgs bumped to a revision that ships node 26.15.1.
- `nix/pnpm.nix`: pnpm 12.26.0 tarball and native binary hashes.
- `nix/desktop.nix`: vite-plus native binding 1.9.0 hashes and the refreshed pnpm deps hash.

## Validation Coverage

- `nix build .#desktop` succeeds on NixOS.
