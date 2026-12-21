# feat(web): add Open in system browser for local HTML files

## Goal

Allow opening local HTML (and PDF) file links directly in the user's default system browser alongside "Open in integrated browser", matching external `http(s)://` link menus and working cleanly across local desktop, remote environments (Tailscale, SSH, T3 Connect), and web clients.

## Included Changes

- `apps/web/src/localApi.ts`:
  - Extract `navigateBlankExternalTab` (`opener = null` + `<a rel="noreferrer">`) and add `openDeferredExternalUrl`, which synchronously reserves a blank tab on web during the click gesture before awaiting async path/asset resolution (closing it on failure) so browsers do not block the pop-up. Desktop Electron delegates to `window.desktopBridge.openExternal` without modifying the `ElectronShell` protocol allowlist.
- `apps/web/src/browser/openFileInPreview.ts`:
  - Extract shared `resolveBrowserPreviewFileAssetUrl` supporting thread workspace files (`workspace-file`, serving sibling CSS/JS/images under `/api/assets/<token>/`), outside-workspace host files (`media-file`), and draft workspace files (`draft-workspace-file` with workspace-relative paths).
  - Add `openFileInSystemBrowser` which resolves the file's signed HTTP(S) asset URL on the environment's `httpBaseUrl` and opens it through `openDeferredExternalUrl`.
- `apps/web/src/components/chat/MarkdownFileLink.tsx` & `apps/web/src/components/ChatMarkdown.tsx`:
  - Add `onOpenInSystemBrowser` prop (included in `areMarkdownFileLinkPropsEqual`) and render `"Open in system browser"` right after `"Open in integrated browser"` in the file link context menu, reusing the existing translated label.
  - Gate availability on `AuthFilesystemReadScope` (and re-check live scope on click) rather than integrated-browser runtime support, so web clients without the integrated browser still offer `"Open in system browser"`, and resolve bare workspace filenames via `resolveHostPath()` before minting the asset URL.
- `apps/web/src/components/files/FilePreviewPanel.tsx`:
  - Add an `"Open in system browser"` header action (`ExternalLinkIcon`) beside `"Open file in preview browser"` for HTML/PDF files.

## Validation Coverage

- `apps/web/src/components/ChatMarkdown.fileLinks.browser.test.tsx`: verifies both `"Open in integrated browser"` and `"Open in system browser"` appear in the context menu on desktop, `"Open in system browser"` remains available without an integrated browser, workspace-relative bare filenames resolve and mint `workspace-file` URLs, and outside-workspace paths mint `media-file` URLs.
- `apps/web/src/components/preview/openPreviewSession.test.ts`: verifies `openFileInSystemBrowser` for workspace, host, draft, and remote `httpBaseUrl` targets, error propagation, and synchronous web tab reservation/close-on-failure ordering.
- `apps/web/src/components/files/FilePreviewPanel.browser.test.tsx`: verifies the `"Open in system browser"` header button opens the minted environment asset URL.
- `apps/web/src/reactCompilerCoverage.test.ts`, `vp run check` on all touched files, `vp run i18n:check`, and `codex review --uncommitted` (clean).
- Real-app verification against an isolated `vp run dev` server: right-clicking `[index.html](index.html)` in chat showed both `"Open in integrated browser"` and `"Open in system browser"`, clicking `"Open in system browser"` minted a signed `/api/assets/<token>/index.html` URL serving both HTML (200 `text/html; charset=utf-8`) and sibling `styles.css` (200 `text/css`), and the FilePreviewPanel header `"Open in system browser"` button opened the same asset route.
