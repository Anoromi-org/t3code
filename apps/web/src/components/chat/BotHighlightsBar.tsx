import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2BotHighlight,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import { openBotHighlights } from "@t3tools/shared/botHighlights";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ReplyIcon } from "lucide-react";
import { useRef, useState, type MouseEvent as ReactMouseEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import {
  getActiveBotHighlightId,
  getBotHighlightNavigationSeq,
  requestBotHighlightBottomJump,
  requestBotHighlightJump,
  setActiveBotHighlightId,
  useActiveBotHighlightId,
} from "./botHighlightStore";
import {
  computeNewerHighlightStep,
  computeNextHighlightAfterDismiss,
  computeOlderHighlightStep,
  orderBotHighlightsNewestFirst,
  resolveActiveHighlightIndex,
} from "./BotHighlightsBar.logic";

interface BotHighlightsBarProps {
  readonly threadRef: ScopedThreadRef;
  readonly bot: OrchestrationV2ThreadBotConfig | undefined;
  readonly canOperate: boolean;
  readonly onReplyToHighlight: (highlight: OrchestrationV2BotHighlight) => boolean;
}

interface BotHighlightsBarViewProps extends BotHighlightsBarProps {
  readonly onResolve: (input: {
    readonly highlightId?: string;
    readonly all?: true;
  }) => Promise<boolean>;
  readonly onStepToHighlight?: (highlight: OrchestrationV2BotHighlight) => void;
  readonly onReturnToBottom?: () => void;
}

/**
 * 1-line docked tray directly above the composer for unresolved bot highlights.
 * Hidden for non-bot threads and when zero unresolved highlights exist.
 */
export function BotHighlightsBar(props: BotHighlightsBarProps) {
  const m = useMessages();
  const resolveHighlights = useOrchestrationCommand(threadEnvironment.resolveBotHighlights, {
    reportFailure: false,
  });

  const handleResolve = async (input: { readonly highlightId?: string; readonly all?: true }) => {
    const result = await resolveHighlights({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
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

  return <BotHighlightsBarView {...props} onResolve={handleResolve} />;
}

export function BotHighlightsBarView(props: BotHighlightsBarViewProps) {
  const gt = useGT();
  const threadKey = scopedThreadKey(props.threadRef);
  const activeHighlightId = useActiveBotHighlightId(threadKey);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  const ordered = orderBotHighlightsNewestFirst(openBotHighlights(props.bot));

  const jumpToHighlight = (highlight: OrchestrationV2BotHighlight) => {
    if (props.onStepToHighlight) {
      setActiveBotHighlightId(threadKey, highlight.id);
      props.onStepToHighlight(highlight);
    } else {
      requestBotHighlightJump(props.threadRef, highlight);
    }
  };
  const readLatestState = useStableCallback(() => ({
    ordered,
    jumpToHighlight,
  }));

  if (props.bot === undefined || ordered.length === 0) {
    return null;
  }

  const activeIndex = resolveActiveHighlightIndex(ordered, activeHighlightId);
  const targetHighlight = activeIndex === null ? ordered[0]! : ordered[activeIndex]!;
  const count = ordered.length;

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
        requestBotHighlightBottomJump(props.threadRef);
      }
      return;
    }
    jumpToHighlight(decision.highlight);
  };

  const handleMainClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    applyStep(event.shiftKey ? "newer" : "older");
  };

  const handleResolve = async (input: { readonly highlightId?: string; readonly all?: true }) => {
    if (!props.canOperate || busy) return;
    setBusy(true);
    setMenuPosition(null);
    const orderedBeforeDismiss = ordered;
    const navSeqBeforeDismiss = getBotHighlightNavigationSeq(threadKey);
    const ok = await props.onResolve(input);
    setBusy(false);
    if (!ok) return;
    if (getBotHighlightNavigationSeq(threadKey) !== navSeqBeforeDismiss) return;
    if (input.all === true || input.highlightId === undefined) {
      setActiveBotHighlightId(threadKey, null);
      return;
    }
    const latest = readLatestState();
    const nextHighlight = computeNextHighlightAfterDismiss(
      orderedBeforeDismiss,
      input.highlightId,
      latest.ordered,
    );
    if (nextHighlight === null) {
      setActiveBotHighlightId(threadKey, null);
      return;
    }
    if (barRef.current?.isConnected !== true) return;
    latest.jumpToHighlight(nextHighlight);
  };

  const handleDismissClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.shiftKey) {
      void handleResolve({ all: true });
      return;
    }
    void handleResolve({ highlightId: targetHighlight.id });
  };

  return (
    <TooltipProvider>
      <div
        ref={barRef}
        className="relative mx-4"
        data-composer-scroll-clearance-surface="true"
        data-testid="bot-highlights-bar"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenuPosition({ x: event.clientX, y: event.clientY });
        }}
      >
        <div
          role="region"
          aria-label={gt({ context: "composer tray: bot attention highlights" })`Highlights`}
          className="@container flex min-h-8 min-w-0 items-center gap-0.5 rounded-t-lg border border-b-0 border-border bg-card py-0.5 ps-1.5 pe-1 text-xs dark:bg-(--surface-raised)"
        >
          <button
            type="button"
            data-testid="bot-highlights-bar-trigger"
            className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            onClick={handleMainClick}
          >
            <span aria-hidden className="h-3.5 w-0.5 shrink-0 rounded-full bg-warning" />
            <span className="shrink-0 font-medium text-foreground">
              <T context="composer tray: bot attention highlights">Highlights</T>
            </span>
            <span
              data-testid="bot-highlights-bar-count"
              className="shrink-0 text-2xs font-medium text-muted-foreground tabular-nums"
            >
              {activeIndex === null ? count : `${activeIndex + 1} / ${count}`}
            </span>
            <span aria-hidden className="shrink-0 text-muted-foreground/50">
              ·
            </span>
            <span
              data-testid="bot-highlights-bar-snippet"
              className="min-w-0 truncate text-muted-foreground"
            >
              {targetHighlight.snippet}
            </span>
          </button>

          <div
            data-testid="bot-highlights-bar-actions"
            className="flex shrink-0 items-center gap-0.5"
          >
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Older highlight`}
                  data-testid="bot-highlights-bar-up"
                  onClick={() => applyStep("older")}
                />
              }
              label={<T>Older highlight</T>}
              side="top"
            >
              <ArrowUpIcon aria-hidden />
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Newer highlight`}
                  data-testid="bot-highlights-bar-down"
                  onClick={() => applyStep("newer")}
                />
              }
              label={<T>Newer highlight</T>}
              side="top"
            >
              <ArrowDownIcon aria-hidden />
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={!props.canOperate || busy}
                  aria-label={gt`Dismiss highlight`}
                  data-testid="bot-highlights-bar-dismiss"
                  onClick={handleDismissClick}
                />
              }
              label={
                <T>
                  Dismiss highlight (<Var>{"Shift+Click"}</Var>: clear all)
                </T>
              }
              side="top"
            >
              <CheckIcon aria-hidden />
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-label={gt`Reply to highlight`}
                  data-testid="bot-highlights-bar-reply"
                  onClick={() => {
                    props.onReplyToHighlight(targetHighlight);
                  }}
                />
              }
              label={<T>Cite highlight in composer</T>}
              side="top"
            >
              <ReplyIcon aria-hidden />
              <span className="hidden @[360px]:inline">
                <T context="verb, cite highlight in composer">Reply</T>
              </span>
            </SharedTooltipTrigger>
          </div>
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
            side="top"
          >
            <MenuItem
              disabled={!props.canOperate || busy}
              onClick={() => void handleResolve({ highlightId: targetHighlight.id })}
            >
              <T>Clear current highlight</T>
            </MenuItem>
            <MenuItem
              disabled={!props.canOperate || busy}
              onClick={() => void handleResolve({ all: true })}
            >
              <T>Clear all highlights</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </TooltipProvider>
  );
}
