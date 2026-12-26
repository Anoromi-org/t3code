# feat(wrapped): read other installs on this disk as their own machines

## Goal

The owner dual-boots NixOS and Ubuntu on one laptop, with a separate T3 Code install on each.
Wrapped should cover both, so the year summary counts the Ubuntu install as a second machine
when it is opened on NixOS.

## Included Changes

- `T3CODE_WRAPPED_OTHER_INSTALLS` takes comma-separated `label=path` entries. A path is a T3 home
  directory (its `userdata/statev2.sqlite` is used) or a `.sqlite` file.
- The server runs the same Wrapped queries against each listed database and returns them as
  `otherInstalls` on `WrappedHistory`. The database is opened read-only with SQLite's
  `immutable=1`, so nothing (not even `-shm`/`-wal` files) is written to the other partition.
- An install that cannot be read logs a warning and is skipped; the local Wrapped still loads.
- The client turns each other install into its own machine, read through the environment that
  returned it. Usage access and thread naming stay with the reading environment.
- `otherInstalls` is optional, so older clients and servers keep working.

## Validation Coverage

- `vp run check` on the touched files.
- Isolated dev server with `T3CODE_WRAPPED_OTHER_INSTALLS=ubuntu=/mnt/ubuntu/home/anoromi/.t3`:
  the Wrapped start page listed `nixos` and `ubuntu`, and the slides showed the Ubuntu
  install's prompts, spend and delegated tasks. No new files appeared next to the Ubuntu database.
