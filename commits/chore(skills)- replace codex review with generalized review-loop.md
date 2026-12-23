# chore(skills): replace codex review with generalized review-loop

## Goal

Replace the outdated `codex review` fork completion requirement in `AGENTS.md` with a generalized, T3 Code-adapted `review-loop` skill derived from Bonsai's `andrii-review-loop` workflow.

## Included Changes

- `.agents/skills/review-loop/SKILL.md`:
  - Add the generalized two-wave cross-model review loop (`Astra` `codex`/`gpt-6.3-astra` high + `Neon` `antigravity`/`gemini-4-neon` high only; no silent fallback to other model families).
  - Include Wave 1 preflight (unbiased Goal & Requirements + Cross-Layer Flow Map, persistent ledger outside the worktree, deterministic repo hygiene checks, persistence/migration safety, and gate-bending/suppression grep), Wave 2 parallel Astra + Neon review (with per-area Astra passes on >1500-line non-generated diffs), dedicated read-only Disprover subagent (no partial-refutation, cross-boundary tracing, strict severity floors), surgical fix scope, sibling/multi-surface parity, anti-regression checks, self-inflicted check, `ASK_USER_BLOCKED` approval gates, Round 2 fix-delta review, post-rebase delta rule, and strict 2-round / 45-minute stop caps.
  - Add a concise **Project Profile: T3 Code** appendix binding the workflow to `AGENTS.md`, `docs/internals/*.md`, `vp run check` / `vp run check:changed` / `vp test run` / `vp run i18n:check` / `vp run knip:check`, `ForkMigrations.ts` (`t3code_fork_migrations` / `hasPendingForkMigrations`), T3 Code's multi-surface parity axes, and `commits/*.md` fork specs.
- `.agents/skills/review-loop/correctness-prompt.md`:
  - Generalized high-recall correctness review prompt (angles A–H) without Bonsai-specific jargon.
- `.agents/skills/review-loop/rules-prompt.md`:
  - Generalized repo rulebook, architecture, multi-surface parity, security, and severity-floor review prompt.
- `AGENTS.md`:
  - Replace the `codex review` requirement under `## Fork-specific completion requirements` with `.agents/skills/review-loop/SKILL.md` (preserving the no-nested-review-loop rule).

## Validation Coverage

- `vp fmt --check` on `AGENTS.md`, `.agents/skills/review-loop/{SKILL,correctness-prompt,rules-prompt}.md`, and this commit spec (passed).
- `vp test run scripts/repo-config.test.ts` (3/4 passed; `keeps AGENTS.md aligned with test, BTCA, and rebase workflow requirements` passed; the commit-spec test failed only on a pre-existing filename mismatch on `main` for `a81dd62b15`).
- Verified zero leaked Bonsai references (`hasami`, `tofu-external-mcp`, `atlas.sum`, `.wdev/bin`, `mise webapp-check`, `rujit`, `bonsai`, `hinoki`, `linear`) and verified all relative markdown links resolve (`.claude/skills/review-loop` resolves via `.claude/skills -> ../.agents/skills`).
