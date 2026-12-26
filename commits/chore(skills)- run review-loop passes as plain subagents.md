# chore(skills): run review-loop passes as plain subagents

## Goal

Code reviews should not depend on one provider's quota. The review loop now runs every pass as a
subagent of any capable model instead of requiring Codex Astra plus Antigravity Neon.

## Included Changes

- `.agents/skills/review-loop/SKILL.md`: reviewers are named by role (Correctness, Rules) and run as
  native subagents; the model and provider requirements and the stop-if-unavailable rule are gone.
- The original skill commit note no longer describes the model requirement.

## Validation Coverage

- Documentation only.
