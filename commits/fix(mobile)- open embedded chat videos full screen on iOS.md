# fix(mobile): open embedded chat videos full screen on iOS

## Goal

On iOS a video embedded in a message, attachment or markdown file preview played only in its
small inline frame. The inline AVKit controls showed no full-screen button, so there was no way
to watch it larger. Video links already opened the native full-screen player.

## Included Changes

- Inline videos on iOS get a full-screen button in the frame's top-left corner. It stops the
  inline player and opens the same native player that video links use.
- The feed row stays out of recycling while the full-screen player is open.
- Android is unchanged: its inline player has its own full-screen control.

## Validation Coverage

- `vp run check` on the touched files, `vp run i18n:check`.
- `useMediaVideoPlayback`, `videoThumbnails` and `filePreview` tests.
