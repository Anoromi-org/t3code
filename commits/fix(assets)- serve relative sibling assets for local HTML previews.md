# fix(assets): serve relative sibling assets for local HTML previews

## Goal

Fix relative sibling and nested asset loading (`styles.css`, `script.js`, ESM `.mjs`, `fetch('./data.json')`, images, fonts, SVGs) when opening local multi-file `.html`/`.htm` pages—especially outside-workspace paths like `file:///home/anoromi/Artifacts/<report>/index.html`—in T3 Code's integrated browser, system browser, file preview panel, and mobile webviews, while preserving strict single-file isolation for non-HTML assets and downloads.

## Included Changes

- `apps/server/src/assets/AssetAccess.ts`:
  - Add `"media-file-html"` signed asset claims scoped strictly to the HTML file's canonical parent directory (`baseDir`, `entryFileName`) for non-download `.html`/`.htm` files resolved via `finalizeAbsoluteMediaFileAsset` (covering outside-workspace `media-file`, absolute `draft-workspace-file`, and linked external folders), with `WorkspacePreviewRevisions` tracking and `renderIntent: "file-preview"`.
  - Keep all non-HTML files and `disposition: "attachment"` downloads on `"media-file-exact"` (device/inode single-file grant that never serves siblings).
  - Add `".json"` to `PREVIEW_ASSET_EXTENSIONS` so `fetch('./data.json')` resolves cleanly with `application/json`.
  - Enforce canonical `realpath` containment inside `baseDir`, reject encoded path separators (`%2f`/`%5c`), raw backslashes, null bytes, empty/`.`/`..`/hidden segments, server-internal paths, disallowed sibling extensions, symlink escapes, and swapped `baseDir` symlinks.
- `apps/server/src/http.ts`:
  - Route `/api/assets/*` through non-credentialed wildcard CORS (`Access-Control-Allow-Origin: *`) in dev mode as well as production so opaque-origin sandboxed HTML previews can run `<script type="module">`, `fetch('./data.json')`, and `@font-face` in both dev and prod.
- `apps/web/src/browser/openFileInPreview.ts`, `apps/web/src/markdown-links.ts`, `apps/web/src/components/ChatMarkdown.tsx`, `apps/web/src/components/desktop/DesktopWebLinkCoordinator.tsx`, `apps/web/src/components/files/FilePreviewPanel.tsx`:
  - Preserve query strings and non-line URL fragments when opening local HTML/PDF links in both the integrated browser and system browser.
  - Accept async path resolvers and `draft` mode in `openFileInPreview` so bare workspace HTML links resolve consistently across both integrated and system browsers.
- `docs/internals/04_environment-auth.md` & `SECURITY.md`:
  - Document the HTML preview folder asset boundary alongside single-file signed asset grants.

## Validation Coverage

- `apps/server/src/assets/AssetAccess.test.ts`: covers outside-workspace `.html`/`.htm` sibling CSS/JS/MJS/JSON/SVG/font/nested assets, accurate MIME/CSP/cache headers, query strings, `disposition: "attachment"` single-file enforcement, non-HTML single-file enforcement, path traversal (`..`, `%2e%2e`, encoded separators, backslashes, null bytes), hidden files/dirs, disallowed extensions, symlink escapes, server-internal path rejection, and swapped `baseDir` invalidation.
- `apps/server/src/http.test.ts`: verifies `/api/assets/*` serves `Access-Control-Allow-Origin: *` for opaque (`Origin: null`) requests in dev mode while keeping `/api/environment` origin restrictions intact.
- `apps/web/src/markdown-links.test.ts`, `apps/web/src/components/preview/openPreviewSession.test.ts`, `apps/web/src/components/ChatMarkdown.fileLinks.browser.test.tsx`, `apps/web/src/components/files/FilePreviewPanel.browser.test.tsx`: verify URL construction, async path resolution, and query/fragment preservation for both integrated and system browsers.
- Real-app browser pass via `test-t3-app` against an isolated `vp run dev` server with an outside-workspace multi-file HTML fixture (`index.html`, `styles.css?v=2`, `script.js`, `module.mjs`, `data.json`, `assets/chart.svg`): verified CSS applied, classic JS and ESM + CORS JSON fetch executed, nested SVG rendered (`240x80`), query/fragment preserved (`?tab=metrics#charts`), all legitimate assets returned HTTP 200, and `.env`, `notes.txt`, `%2e%2e/index.html`, and `assets%2fchart.svg` returned HTTP 404.
- `vp run check` on all 12 touched files (0 format/lint/type errors), `vp run knip:check` (clean), and `codex review --uncommitted` (no actionable findings).
