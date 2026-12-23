---
name: review-loop
description: Run a parallel Astra + Neon cross-model code review loop with preflight, independent disprover, and surgical fix-delta verification. Use when the user says "review loop" or after completing a feature or fix.
---

# Review Loop

Review the current branch's changes (plus uncommitted and untracked work) against its base branch `<base>`, fix confirmed in-scope defects without regressions, and verify fixes with a focused delta round.

Determine `<base>`: the PR's base branch or the branch this worktree was cut from; ask if unclear. When a remote exists, fetch `<base>` first (never use `--no-verify`). Review `git diff $(git merge-base <base-ref> HEAD)` plus uncommitted and untracked files against the repository's rulebooks (`AGENTS.md`, `REVIEW.md` if present, relevant `docs/internals/` docs, and any directory-level guidance for touched areas). Do not commit or push during the loop. Never loosen a failing check, test, or lint rule to get green — fix the change or report it.

**No nested review loops:** Never invoke `review-loop` from inside an active review, reviewer subagent, or disprover subagent.

**Models (Astra + Neon only):** Call `orchestrator_capabilities` once (when delegating across providers) and use **Astra (`codex` / `gpt-6.3-astra`, high reasoning) + Neon (`antigravity` / `gemini-4-neon`, high reasoning) only** — no other model families. If a required provider or model is unavailable, report it and stop; do not silently fall back to another model family. Standard runs use **3 passes in 2 waves**: Wave 1 Neon preflight, then Wave 2 parallel Astra + Neon review.

## Wave 1: Preflight (before Round 1)

Run all four checks before spawning reviewers, and re-run steps 3–4 after fixes and after any rebase:

1. **Spec, behavior-delta & cross-layer flow preflight (1 Neon pass):** Read the user request, any linked issue/ticket (including all comments), open PR review threads, explicit user decisions, and the diff (`git diff $(git merge-base <base-ref> HEAD)` plus uncommitted/untracked files). Produce a concise **Preflight doc** with two distinct sections:
   - **Goal & Requirements (Spec & Behavior-Delta checklist):** The goal and Keep / Drop / Scope requirements from the user/issue/PR **only** (distinguishing core requirements from secondary workstreams in a multi-part proposal) — **never** present the branch's implementation choices as the goal — marked `covered / missing / unclear` with `file:line`, plus every behavior change or removed guard, sweep, or check in the diff.
   - **Cross-Layer Flow Map & Open Gaps:** Changed flows, wire/API contracts, and both-way caller & sibling-site tracing (paired backend/client/CLI/MCP/storage layers, sibling entry points/wrappers/surfaces sharing the same invariant, and generated artifacts/translations/schemas), ending with explicit **Open gaps**.
     Any diff change that contradicts a stated Keep/Scope requirement or silently alters existing behavior is a **`blocker`** unless explicitly confirmed with the user and documented.
2. **Persistent ledger:** Create a ledger file outside the worktree (e.g., in the agent scratch directory or `/tmp/review-loop-<sanitized-branch>.md`) so findings and open questions survive compaction:
   `file:line | severity | origin (branch-caused vs pre-existing vs loop-added) | summary | status (fixed / deferred / refuted / open-question / ASK_USER_BLOCKED) | reason`
   Every open policy question or deferral persists in the ledger and in **every later report** until explicitly resolved.
3. **Deterministic repo hygiene & changed-files checks:** Run the repository's fast changed-file checks from `AGENTS.md` / the Project Profile below (formatting, lint/typecheck on touched files, dead-code/unused-export checks, translation/catalog checks when user-facing copy changes, generated code freshness, and any required release/commit metadata). Log any failing gate or missing required artifact as a **`blocker`** immediately.
4. **Deterministic persistence/migration safety & gate-bending check:**
   - **Persistence & migrations:** If any schema, migration, or persisted-state file is added or modified, verify ordering/numbering against `<base>`, non-destructive backward compatibility with existing persisted rows/state, idempotent replay, and any project-specific migration ledger rules (see Project Profile). Broken migration ordering or destructive/incompatible state changes = **`blocker`**.
   - **Gate bending & suppressions:** Grep the added lines (`^+`) of the diff for newly introduced suppressions or loosened gates (`oxlint-disable`, `eslint-disable`, `@ts-expect-error`, `@ts-ignore`, `#[allow(`, `#[ignore]`, `.skip(`, `.only(`, widened baselines/allowlists, raised budgets/thresholds). Any newly added suppression or loosened check not explicitly allowed with its required reason by repo rules (or explicit user decision) = **`blocker`**.

## Wave 2: Parallel Cross-Model Review

Start **both reviewers in the same turn** (parallel) after Wave 1 preflight:

1. **Astra Correctness:** Pass [correctness-prompt.md](correctness-prompt.md) verbatim.
2. **Neon Review (correctness + architecture + non-deterministic rules):** Pass [rules-prompt.md](rules-prompt.md) verbatim for non-deterministic repo rules (`AGENTS.md`, `REVIEW.md` if present, applicable `docs/internals/` docs) and severity floors (skipping mechanical checks already verified in preflight steps 3–4), **plus** general correctness, regressions, callers/data flow, multi-surface parity, and security invariants.

- **Large-diff exception (>1500 changed lines outside generated files, i18n catalogs/JSON, and lockfiles):** Beyond the standard 3 passes, also run one per-area **Astra** correctness pass (one per touched app, package, or subsystem) with [correctness-prompt.md](correctness-prompt.md) verbatim, only that area's diff, and instructions to trace callers and consumers outside it.

**Unbiased reviewer brief:** After each reviewer's prompt, pass:

- The Preflight doc (unbiased **Goal & Requirements** — never framing the branch's design choices as the goal; treat any PR-comment or follow-up fix as brand-new behavior: who can trigger it, from where, with what side effects — plus the **Cross-Layer Flow Map & Open Gaps**).
- The diff (`git diff $(git merge-base <base-ref> HEAD)` on Round 1; **the Round 1 fix-delta diff plus the ledger file on Round 2**).
- The applicable repo rulebook paths (`AGENTS.md`, `REVIEW.md` if present, matching `docs/internals/` files, and Project Profile notes) for Neon.
- This line verbatim: `report only; no edits, commits, pushes or forge/PR calls.` Fixer subagents must not commit, push, or call forge/PR tools either.

## Each Round

1. **`git add -N` untracked files** (never scratch files outside the repo) so `git diff` includes them (`git reset` those paths when the round ends), then run the reviewers in parallel and wait for them. A reviewer that errors or ends without a result (an explicit "no findings" is a result) is a failed run, not a clean one: rerun it or report it.
2. **Dedicated read-only Disprover subagent** (never reuse a reviewer or fixer as disprover): Return only `confirmed` or `refuted` + verified severity for each new finding, each concrete Open gap from preflight, **and any previously deferred item raised again or at a higher severity** (never lock deferrals; only skip items already refuted on unchanged code).
   - **No partial-refutation:** If one cited sub-example is wrong but the underlying defect, fallback, or missing branch holds on other valid inputs, return `confirmed` on the surviving scope (never refute the whole finding).
   - **Trace across boundaries:** Before refuting or confirming a guard-scope or contract finding, trace the actual upstream data producer and downstream consumer across language/process/IPC/RPC boundaries; before confirming a missing-check or auth finding, verify router middleware, scope guards, wrappers, and callers, and refute if an upstream gate already enforces it across all paths reaching the handler.
   - On Round 2, explicitly check whether any Round 1 review edit introduced a regression. Do not ask the disprover to design new subsystems.
   - **Severity floors (never downgrade or defer as minor/cleanup):**
     - **`blocker`:** Any confirmed violation of a mandatory repo gate (gate bending/unjustified suppressions, broken migration ordering or backward compatibility, undocumented behavior change or spec contradiction, missing required release/commit metadata, broken cross-layer contract or error handling), **or** any action (button, command, shortcut, MCP tool, or RPC/route) newly offered in a state where it was not offered before whose permission/auth guard is weaker than the strictest existing path with the same side effect.
     - **`major`:** A new check reading raw fields/state where a shared helper/selector/predicate already exists, **or** an unupdated sibling surface (entry point, client, provider, agent/MCP path, or reverse state) for the feature's invariant — even if the untouched surface predated the branch — cannot be downgraded to `minor` or deferred as pre-existing cleanup.
3. **Scope, parity & anti-regression rules on fixes** (before applying Round 1 edits, snapshot the pre-fix state in the scratch directory — e.g., save `git diff $(git merge-base <base-ref> HEAD)` or pre-fix file copies — so Round 2 reviews only the fix-delta):
   - **Branch-caused & in-scope (fix in the loop):** Confirmed **blockers and majors** that are requirement-blocking gaps in the requested feature/fix or defects caused by the branch — **even if the fix crosses files/packages or exceeds 30 lines**. Explicitly includes:
     - **New entry points to risky operations:** Adding a UI, command, shortcut, or MCP entry point to a risky operation is **branch-caused**, even if the backend/API already allowed it on `<base>`.
     - **Cross-layer & sibling parity:** Missing server/client/validator enforcement, stale generated code/translations/contracts, sibling call-sites/surfaces sharing the same invariant, shared-helper parity, and sibling wrappers/tools when an RPC/route gains a new status, error, or option.
     - Plus confirmed, in-scope tiny (<10-line) correctness fixes (branch-caused or exposed by the diff, subject to the approval gates below) — these override the minor-skip rule. **List other minors/nits in the final report; do not fix them in the loop.**
   - **Approval-gated (`ASK_USER_BLOCKED` — ask the user; never silently defer):** Any in-scope fix that requires introducing a **new lock/synchronization primitive, persistent store/queue, new public interface/service contract** (a targeted method on an existing internal service/interface is in-scope), **schema/migration, external API, or unrequested product-policy decision**, or an **unrelated refactor**. Likewise, when a multi-part proposal includes **secondary workstreams** omitted by a focused branch — unless already confirmed with the user — flag and confirm scope (`ASK_USER_BLOCKED`) rather than building them autonomously. If a confirmed finding hits this gate, record `ASK_USER_BLOCKED` in the ledger and pause to ask the user (or stop and report it as unresolved — never mark the loop clean). **Unattended runs:** when running unattended (no human at keyboard), if a confirmed blocker/major hits this gate, do not pause indefinitely — apply the safest non-breaking fix and list the unresolved decision prominently at the top of the ledger and final handoff (still never marking the loop clean).
   - **Anti-regression discipline (preserve existing behavior, no test bloat):**
     - Keep each fix minimal and surgical to the confirmed defect; preserve existing passing behavior outside it.
     - Before finishing any review edit, verify three regression vectors:
       1. **Guard scope** — no widened condition blocking valid inputs, empty/zero/negative values, undo/redo/reverse states, or permitted local/remote actions.
       2. **Fallbacks & callers** — no dropped deserialization default, warning/error context, read-failure fallback, or non-UI caller (CLI, MCP, scheduled tasks, background workers, retries).
       3. **Side-effect ordering** — no reordered timer/timeout, persistence/cursor advance, event emission, or error propagation causing races or duplicate retries.
     - **Respect the repo's test keep bar:** Do not add new unit tests for trivial plumbing or serialization; **do** run _existing_ affected tests and fix or intentionally update any broken expectation (never weaken assertions or skip tests).
   - **Self-inflicted check:** If a round's confirmed findings are all in code the previous round added — or a review edit breaks existing passing behavior — **stop and revert or simplify that edit** instead of layering more machinery on top.
   - **Deferrals:** Defer only truly pre-existing findings unrelated to the feature's invariant that the branch did not expose and non-critical improvements outside the stated requirement, recording each with a reason in the ledger (and keeping it in every later report until resolved).
4. **Verify & update ledger:** Run the repo's focused checks and **existing affected tests** for what changed, re-run deterministic preflight steps 3–4, and update the ledger file.

## Post-Rebase Rule (mandatory before push/PR)

If the branch is rebased onto `<base>` after a review round (or after the loop finished), do **not** push or open a PR straight away:

1. Re-run deterministic preflight steps 3–4 (repo hygiene checks, persistence/migration safety vs new `<base>`, gate-bending grep, and checks/existing affected tests).
2. Run a focused **delta review** (Astra Correctness + Neon Review) on the rebase/conflict-resolution diff and any files that overlapped commits newly landed on `<base>` (to catch upstream contract drift such as renamed fields/keys, moved guards, or changed helpers).

## Stop Rules (strict)

- The loop ends when a round finds **no new blockers, majors, or in-scope <10-line correctness fixes worth fixing** (and no unresolved `ASK_USER_BLOCKED` items), deterministic preflight steps 3–4 are clean, and checks + existing affected tests pass (or fail the same way on `<base>`).
- **Verify fixes on Round 2:** When Round 1 applies edits, run Round 2 as a **fix-delta review** (Astra Correctness + Neon Review in parallel on the Round 1 edit delta + ledger) to verify the fix (including sibling parity) and catch review-edit regressions. If Round 2 flags a regression in Round 1's edits, revert or simplify and stop instead of starting Round 3.
- **Hard cap: max 2 rounds and max 45 minutes total.** If the loop hits 2 rounds or 45 minutes — or still has unverified fixes or unresolved `ASK_USER_BLOCKED` items at the cap — stop immediately and report open/unverified items to the user.

## Final Report

Report:

- Which passes ran (preflight, Astra, Neon), rounds completed, and wall-clock time.
- Deterministic preflight results (repo hygiene/checks, persistence/migrations, suppressions, spec alignment).
- What was fixed (with `file:line`).
- Every open policy question, `ASK_USER_BLOCKED` item, and deferral (including unfixed minors) with reasons — carrying forward unresolved items until explicitly closed.
- Deliberate behavior decisions to call out in the commit or PR description.
- Check and existing-test results (quote failures verbatim).

---

## Project Profile: T3 Code

When running inside this T3 Code repository, apply these concrete bindings to the generalized workflow above:

- **Rulebooks to load for Neon:** Root `AGENTS.md`, every matching `docs/internals/*.md` file from `AGENTS.md`'s _Internal docs by area_ table, `SECURITY.md` (when touching auth, MCP, guest links, assets, or remote/relay routes), and `.agents/uncodixify/AGENTS.md` (when touching frontend UI).
- **Deterministic preflight & verification commands:**
  - Focused iteration: `vp run check <touched-paths>` (format, Effect-aware Oxlint, and typecheck; never plain `vp lint` or `vp check`, which fail without the `effecttsgo` plugin) and `vp test run <affected-test-files>` (never `bun test`).
  - Targeted hygiene checks: `vp run i18n:check` (when user-facing copy changes in web/mobile/desktop), `vp run knip:check` (when code, exports, or manifests change), and `vp test run scripts/repo-config.test.ts` (checks `commits/<subject>.md` fork specs for commits above `upstream/main`).
  - Before push: `vp run check:changed` (do not run repo-wide `vp run -r test` unless asked).
  - Never run against or write to `~/.t3/userdata`, never set `VITE_HTTP_URL` / `VITE_WS_URL`, and never kill processes by pattern (`pkill -f` / `pgrep | kill`).
- **Gate-bending specifics:** `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>` is allowed only when synchronizing with an external system with a concrete `-- <why>` reason (`AGENTS.md`). Any other newly added suppression (`oxlint-disable`, `eslint-disable`, `@ts-expect-error`, `@ts-ignore`, `.skip(`, `.only(`, widened allowlists/budgets) without explicit repo-rule authorization or user sign-off is a **`blocker`**.
- **Persistence & fork migrations (`apps/server/src/persistence/`):**
  - Fork-only migrations live in `apps/server/src/persistence/Migrations/Fork/ForkMigrations.ts` (`t3code_fork_migrations`), numbered independently of upstream (append only; never renumber, never rewrite or remove `effect_sql_migrations` rows).
  - Verify `hasPendingForkMigrations` detects new fork migrations on startup, upgrades preserve existing `statev2.sqlite` rows/columns, and repeated migration runs are idempotent.
- **Multi-surface parity axes (from `AGENTS.md` _Hit every surface_):**
  - **Entry points:** Chat view, Settings, command palette, keybindings, sidebar/right rail.
  - **Clients:** Web (local `t3` + `app.t3.codes`), Desktop (Electron shell/IPC + external Corkdiff), Mobile (`apps/mobile` React Native + `apps/mobile-nitro`), shared client logic in `packages/client-runtime`.
  - **Providers:** Every provider adapter needs an explicit decision (including "not supported here").
  - **Agents & RPC:** User-triggered capabilities live in Effect services (`Effect.fn("Service.operation")`) reachable by MCP tools and scheduled tasks; client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative).
  - **Contracts, reverse states & connection modes:** Wire changes go in `packages/contracts`; every way in has a way out and visibility (no one-way doors); flows work across local, remote/relay, and T3 Connect tunnel modes.
  - **UI & performance:** `apps/web/src/components/ui` primitives own their styling (`shadcn/no-restyle`), React Compiler coverage stays passing, no continuously repainting animations, no bloated WebSocket payloads.
- **Excluded from the >1500-line large-diff threshold:** `pnpm-lock.yaml`, `*.gen.ts`, generated GraphQL files, and i18n translation catalogs (`apps/{web,mobile}/src/i18n/translations/`, `apps/marketing/src/i18n/`).
