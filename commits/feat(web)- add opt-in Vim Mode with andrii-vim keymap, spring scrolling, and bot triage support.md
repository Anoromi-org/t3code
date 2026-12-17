# feat(web): add opt-in Vim Mode with andrii-vim keymap, spring scrolling, and bot triage support

## Goal

Give keyboard-first web and desktop users an opt-in Vim modal navigation and zero-mouse citing
workflow (`andrii-vim` and standard `vim` presets) with zero impact when disabled (`vimKeyset: "off"`).

## Included Changes

- Settings & discovery: opt-in `vimKeyset` (`"off" | "andrii-vim" | "vim"`, default `"off"`) in
  `packages/contracts/src/settings.ts`, exposed in Settings → Keybindings and the Command Palette
  (`Vim mode`).
- Modal key engine (`apps/web/src/vim/`): scoped LIFO command registry with numeric count prefixes,
  multi-key sequences (`g g`, `g s`, `g c`, `g d`, `g p`, `g n`, `z a`, `z M`, `z R`), reactive
  `pendingKeys` store, and editable/dialog/terminal guards so typing and existing `Mod+` shortcuts
  are never hijacked.
- Timeline cursor & zero-mouse citing: detached gutter cursor overlay (`[data-vim-overlay-layer]`),
  Visual (`v`) and Visual-Line (`V`) range selection via CSS Custom Highlight API, `c` citing into
  the composer via `onCiteAssistantText`, `y` yank, `i`/`a` insert, `r` reply, `/` find with `;`/`,`,
  fold toggles, and sidebar (`g s`) + pane navigation (`Tab`/`Shift+Tab`, `?` cheatsheet, compact
  bottom status strip).
- Unified critically damped scroll spring (`apps/web/src/lib/scrollSpring.ts`): shared analytical
  zero-overshoot spring with frame-rate-independent stepping, velocity-preserving mid-flight
  retargeting, lockstep overlay sync, reduced-motion snap, and exclusive per-scroller ownership so
  Vim navigation and Bot Triage previews never fight over `scrollTop`.
- Bot Triage Queue integration (`BotTriageQueue.tsx`, `MessagesTimeline.tsx`, `timelineBlocks.ts`):
  stable block keys for `[data-triage-item-id]` sections, `g p` (Peek) and `g n` (Next) shortcuts in
  Normal mode, `j`/`k` (and `t`/`n`) waiting-row navigation with live in-thread spring preview,
  `Enter` to open into the feed and land the Vim cursor on the revealed section, and `Escape` to
  close cleanly back to Normal timeline mode.

## Validation Coverage

`vimEngine.test.ts` covers keyset presets, count prefixes, multi-key sequences, and text motions.
`scrollSpring.test.ts` covers zero-overshoot stepping, velocity preservation across retargets,
exclusive scroller ownership, user scroll cancellation, and reduced-motion snap.
`VimMode.browser.test.tsx` verifies Normal navigation, Visual/Visual-Line citing, fold toggling,
sidebar thread switching, and Bot Triage Up-Next Peek (`g p`, `j`/`k`/`t`, `Enter`, `Escape`, `g n`,
and cursor landing on revealed sections).
