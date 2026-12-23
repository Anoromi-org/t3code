import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadBotConfig } from "@t3tools/contracts/orchestrationV2";
import { openBotHighlights } from "@t3tools/shared/botHighlights";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { registerBotHighlightsVimBridge } from "~/vim/vimActionsBridge";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  getActiveBotHighlightId,
  requestBotHighlightBottomJump,
  requestBotHighlightJump,
  setActiveBotHighlightId,
} from "./botHighlightStore";
import {
  computeNewerHighlightStep,
  computeOlderHighlightStep,
  orderBotHighlightsNewestFirst,
} from "./ThreadDetailsBotHighlights.logic";

/**
 * Registers the thread's Bot Highlights Vim bridge (`[h`, `]h`, `dh`) independently of the
 * right-rail panel so Vim highlight shortcuts keep working even when Thread Details is collapsed.
 */
export function useBotHighlightsVimBridge(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly bot: OrchestrationV2ThreadBotConfig | undefined;
  readonly canOperate: boolean;
  readonly active: boolean;
}): void {
  const m = useMessages();
  const view = useOwnerWindow();
  const resolveHighlights = useOrchestrationCommand(threadEnvironment.resolveBotHighlights, {
    reportFailure: false,
  });

  const latestRef = useRef({
    threadRef: input.threadRef,
    bot: input.bot,
    canOperate: input.canOperate,
    resolveHighlights,
    m,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registered owner-window Vim bridge pointed at current thread/bot handlers without re-registering on every render
  useEffect(() => {
    latestRef.current = {
      threadRef: input.threadRef,
      bot: input.bot,
      canOperate: input.canOperate,
      resolveHighlights,
      m,
    };
  }, [input.threadRef, input.bot, input.canOperate, resolveHighlights, m]);

  const hasBot = input.bot !== undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers/unregisters the owner-window Vim bridge for bot highlights
  useEffect(() => {
    if (!input.active || input.threadRef === null || !hasBot) return;
    return registerBotHighlightsVimBridge(
      {
        hasHighlights: () => openBotHighlights(latestRef.current.bot).length > 0,
        stepOlder: () => {
          const { threadRef, bot } = latestRef.current;
          if (threadRef === null || bot === undefined) return false;
          const ordered = orderBotHighlightsNewestFirst(openBotHighlights(bot));
          const key = scopedThreadKey(threadRef);
          const decision = computeOlderHighlightStep(ordered, getActiveBotHighlightId(key));
          if (decision.kind !== "highlight") return false;
          requestBotHighlightJump(threadRef, decision.highlight);
          return true;
        },
        stepNewer: () => {
          const { threadRef, bot } = latestRef.current;
          if (threadRef === null || bot === undefined) return false;
          const ordered = orderBotHighlightsNewestFirst(openBotHighlights(bot));
          const key = scopedThreadKey(threadRef);
          const decision = computeNewerHighlightStep(ordered, getActiveBotHighlightId(key));
          if (decision.kind === "none") return false;
          if (decision.kind === "bottom") {
            requestBotHighlightBottomJump(threadRef);
            return true;
          }
          requestBotHighlightJump(threadRef, decision.highlight);
          return true;
        },
        dismissHighlight: (highlightId) => {
          const {
            threadRef,
            canOperate,
            resolveHighlights: runResolve,
            m: resolveMsg,
          } = latestRef.current;
          if (threadRef === null || !canOperate) return;
          const key = scopedThreadKey(threadRef);
          void runResolve({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, highlightId },
          }).then((result) => {
            if (result._tag === "Failure") {
              if (!isAtomCommandInterrupted(result)) {
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: resolveMsg(msg("Could not clear highlight")),
                    description:
                      thrownErrorMessage(squashAtomCommandFailure(result), resolveMsg) ?? "",
                  }),
                );
              }
              return;
            }
            if (getActiveBotHighlightId(key) === highlightId) {
              setActiveBotHighlightId(key, null);
            }
          });
        },
      },
      view,
    );
  }, [input.active, input.threadRef, hasBot, view]);
}
