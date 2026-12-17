import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { restoreFocusOnThreadEnter } from "../../lib/terminalFocus";
import { isThreadComposerFocusSuppressed, setVimModeAndPane } from "../../vim/vimEngine";

/** Restores thread focus as soon as the composer mounts. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    if (!threadRef || !enabled || !root) return;
    return restoreFocusOnThreadEnter(threadRef, {
      root,
      focusComposer: () => {
        // Keep focus on a sidebar rename input or the draft project picker trigger.
        const active = root.ownerDocument.activeElement;
        if (active?.matches("[data-sidebar-row] input, [data-draft-project-trigger]")) return;
        if (getClientSettings().vimKeyset !== "off" && isThreadComposerFocusSuppressed()) {
          const scroller =
            root.querySelector<HTMLElement>(
              '[data-workspace-area="conversation"] [data-workspace-focus-default]',
            ) ??
            root.querySelector<HTMLElement>(".messages-timeline-scroll") ??
            root.querySelector<HTMLElement>('[data-workspace-area="conversation"]');
          scroller?.focus({ preventScroll: true });
          setVimModeAndPane("normal", "timeline", root.ownerDocument.defaultView ?? undefined);
          return;
        }
        focusComposer();
      },
    });
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
