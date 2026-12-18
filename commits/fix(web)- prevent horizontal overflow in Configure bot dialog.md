# fix(web): prevent horizontal overflow in Configure bot dialog

## Goal

Prevent long thread and project titles inside the "Configure bot" dialog from expanding the dialog `<fieldset>` past the modal width and pushing the Triage queue switch, waiting-list count, and row action buttons off-screen.

## Included Changes

- `apps/web/src/components/BotConfigDialog.tsx`:
  - Add `min-w-0 w-full` to `<form>` and `<fieldset>` so the browser default `fieldset { min-inline-size: min-content }` does not expand to the unwrapped width of `truncate` rows.
  - Constrain the Scope project list, Waiting list, and Ignored list containers and flex rows with `min-w-0`, add `min-w-0 flex-1` to the Triage queue label/description container, and keep `shrink-0` on the Triage queue `<Switch>` and Waiting list count.
- `apps/web/src/components/projectScriptEditor.tsx`:
  - Apply the same `min-w-0 w-full` constraint to `<form>` and `<fieldset>` (the only other `<fieldset>` in `apps/web/src` missing `min-w-0` or `contents`).

## Validation Coverage

- Verified visually in the real web app (`T3CODE_HOME="$PWD/.t3" vp run dev` via T3 Browser panel) at 1280×900 and 375×812 with long project, waiting-list, and ignored thread titles: `viewport.scrollWidth === viewport.clientWidth`, `fieldset` `minInlineSize === "0px"`, Triage queue switch toggles and stays inside dialog bounds, and all waiting/ignored action buttons remain visible.
- `vp test run apps/web/src/reactCompilerCoverage.test.ts` (1690/1690 passed).
- `vp test run apps/web/src/components/projectScriptEditor.browser.test.tsx` (3/3 passed).
- `vp run check apps/web/src/components/BotConfigDialog.tsx apps/web/src/components/projectScriptEditor.tsx` (0 errors, 0 warnings).
- `codex review --uncommitted` (no actionable findings).
