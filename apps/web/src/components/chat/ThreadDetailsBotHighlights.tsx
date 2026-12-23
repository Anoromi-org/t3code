import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotHighlight,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { openBotHighlights } from "@t3tools/shared/botHighlights";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useState, type MouseEvent as ReactMouseEvent } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Menu, MenuItem, MenuPopup } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import {
  getActiveBotHighlightId,
  requestBotHighlightBottomJump,
  requestBotHighlightJump,
  setActiveBotHighlightId,
  useActiveBotHighlightId,
} from "./botHighlightStore";
import {
  computeNewerHighlightStep,
  computeOlderHighlightStep,
  orderBotHighlightsNewestFirst,
  resolveActiveHighlightIndex,
} from "./ThreadDetailsBotHighlights.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "./threadDetailsPanelStyles";

interface ThreadDetailsBotHighlightsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onStepToHighlight?: (highlight: OrchestrationV2BotHighlight) => void;
  readonly onReturnToBottom?: () => void;
}

interface ThreadDetailsBotHighlightsViewProps extends ThreadDetailsBotHighlightsProps {
  readonly bot: OrchestrationV2ThreadBotConfig | undefined;
  readonly canOperate: boolean;
  readonly onResolve: (input: {
    readonly highlightId?: string;
    readonly all?: true;
  }) => Promise<boolean>;
}

/**
 * 1-line right-rail stepper for unresolved bot highlights (`[ | Highlights   3 | ↑ | ↓ ]`).
 * Hidden for non-bot threads and when zero unresolved highlights exist.
 */
export function ThreadDetailsBotHighlights(props: ThreadDetailsBotHighlightsProps) {
  const m = useMessages();
  const activeThreadRef = scopeThreadRef(props.environmentId, props.threadId);
  const thread = useQuietThreadShell(activeThreadRef);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const resolveHighlights = useOrchestrationCommand(threadEnvironment.resolveBotHighlights, {
    reportFailure: false,
  });

  const handleResolve = async (input: { readonly highlightId?: string; readonly all?: true }) => {
    const result = await resolveHighlights({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        ...(input.highlightId === undefined ? {} : { highlightId: input.highlightId }),
        ...(input.all === true ? { all: true as const } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not clear highlights")),
            description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
          }),
        );
      }
      return false;
    }
    return true;
  };

  return (
    <ThreadDetailsBotHighlightsView
      {...props}
      bot={thread?.bot}
      canOperate={canOperate}
      onResolve={handleResolve}
    />
  );
}

export function ThreadDetailsBotHighlightsView(props: ThreadDetailsBotHighlightsViewProps) {
  const gt = useGT();
  const activeThreadRef = scopeThreadRef(props.environmentId, props.threadId);
  const threadKey = scopedThreadKey(activeThreadRef);
  const activeHighlightId = useActiveBotHighlightId(threadKey);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const ordered = orderBotHighlightsNewestFirst(openBotHighlights(props.bot));
  if (props.bot === undefined || ordered.length === 0) {
    return null;
  }

  const activeIndex = resolveActiveHighlightIndex(ordered, activeHighlightId);
  const activeHighlight = activeIndex === null ? null : ordered[activeIndex]!;
  const count = ordered.length;

  const closePopover = () => {
    useRightPanelStore.getState().setThreadPanelOpen(activeThreadRef, "popover", false);
  };

  const applyStep = (direction: "older" | "newer") => {
    const currentId = getActiveBotHighlightId(threadKey);
    const decision =
      direction === "older"
        ? computeOlderHighlightStep(ordered, currentId)
        : computeNewerHighlightStep(ordered, currentId);
    if (decision.kind === "none") return;
    if (decision.kind === "bottom") {
      if (props.onReturnToBottom) {
        setActiveBotHighlightId(threadKey, null);
        props.onReturnToBottom();
      } else {
        requestBotHighlightBottomJump(activeThreadRef);
      }
      closePopover();
      return;
    }
    if (props.onStepToHighlight) {
      setActiveBotHighlightId(threadKey, decision.highlight.id);
      props.onStepToHighlight(decision.highlight);
    } else {
      requestBotHighlightJump(activeThreadRef, decision.highlight);
    }
    closePopover();
  };

  const handleMainClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    applyStep(event.shiftKey ? "newer" : "older");
  };

  const handleResolve = async (input: { readonly highlightId?: string; readonly all?: true }) => {
    if (!props.canOperate || busy) return;
    setBusy(true);
    setMenuPosition(null);
    const ok = await props.onResolve(input);
    setBusy(false);
    if (!ok) return;
    if (input.all === true || input.highlightId === getActiveBotHighlightId(threadKey)) {
      setActiveBotHighlightId(threadKey, null);
    }
  };

  return (
    <TooltipProvider>
      <ThreadDetailsSection
        headingId="thread-details-bot-highlights-heading"
        title={gt({ context: "thread details section: bot attention highlights" })`Highlights`}
        showHeading={false}
        data-testid="thread-details-bot-highlights"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenuPosition({ x: event.clientX, y: event.clientY });
        }}
      >
        <div className="flex min-w-0 items-center gap-0.5">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            className="min-w-0 flex-1"
            data-testid="thread-details-bot-highlights-trigger"
            onClick={handleMainClick}
          >
            <span aria-hidden className="h-3.5 w-0.5 shrink-0 rounded-full bg-warning" />
            <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
              <T>Highlights</T>
            </span>
            <span
              data-testid="thread-details-bot-highlights-count"
              className="ms-auto shrink-0 text-2xs font-medium text-muted-foreground tabular-nums"
            >
              {activeIndex === null ? count : `${activeIndex + 1} / ${count}`}
            </span>
          </ThreadDetailsControl>
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`Older highlight`}
                data-testid="thread-details-bot-highlights-up"
                onClick={() => applyStep("older")}
              />
            }
            label={
              <>
                <T>Older highlight</T>
              </>
            }
            side="bottom"
          >
            <ArrowUpIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`Newer highlight`}
                data-testid="thread-details-bot-highlights-down"
                onClick={() => applyStep("newer")}
              />
            }
            label={
              <>
                <T>Newer highlight</T>
              </>
            }
            side="bottom"
          >
            <ArrowDownIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        </div>

        <Menu
          open={menuPosition !== null}
          onOpenChange={(open) => {
            if (!open) setMenuPosition(null);
          }}
        >
          <MenuPopup
            anchor={
              menuPosition
                ? {
                    getBoundingClientRect: () => new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                  }
                : undefined
            }
            align="start"
            side="bottom"
          >
            {activeHighlight !== null ? (
              <MenuItem
                disabled={!props.canOperate || busy}
                onClick={() => void handleResolve({ highlightId: activeHighlight.id })}
              >
                <T>Clear current highlight</T>
              </MenuItem>
            ) : null}
            <MenuItem
              disabled={!props.canOperate || busy}
              onClick={() => void handleResolve({ all: true })}
            >
              <T>Clear all highlights</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </ThreadDetailsSection>
    </TooltipProvider>
  );
}
