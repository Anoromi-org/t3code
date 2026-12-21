import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotPin } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, PinIcon, Undo2Icon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  formatRelativeElapsed,
  relativeTimeElapsedMs,
} from "@t3tools/client-runtime/relative-time";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { requestBotPinJump } from "./botPinJumpStore";
import { isBotPinStale, msUntilBotPinAgeChange } from "./ThreadDetailsBotPins.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

const BOT_PIN_UNDO_WINDOW_MS = 8_000;

interface RemovedPinsSnapshot {
  readonly pins: ReadonlyArray<OrchestrationV2BotPin>;
  readonly busy: boolean;
}

interface RemovedPinsBucket {
  snapshot: RemovedPinsSnapshot;
  timer: ReturnType<typeof setTimeout> | null;
}

const EMPTY_REMOVED_PINS_SNAPSHOT: RemovedPinsSnapshot = {
  pins: [],
  busy: false,
};

// Persists recent pin removals outside the component so closing and reopening the
// transient Thread Details popover (including jumping to another pin) keeps Undo available.
const removedPinsByThread = new Map<string, RemovedPinsBucket>();
const removedPinsListeners = new Set<() => void>();

function notifyRemovedPinsListeners() {
  for (const listener of removedPinsListeners) listener();
}

function clearBucketTimer(bucket: RemovedPinsBucket) {
  if (bucket.timer !== null) {
    clearTimeout(bucket.timer);
    bucket.timer = null;
  }
}

function commitRemovedPinsBucket(
  threadKey: string,
  bucket: RemovedPinsBucket,
  nextSnapshot: RemovedPinsSnapshot,
) {
  bucket.snapshot = nextSnapshot;
  clearBucketTimer(bucket);
  if (nextSnapshot.pins.length === 0 && !nextSnapshot.busy) {
    removedPinsByThread.delete(threadKey);
  } else {
    removedPinsByThread.set(threadKey, bucket);
    if (!nextSnapshot.busy && nextSnapshot.pins.length > 0) {
      bucket.timer = setTimeout(() => {
        if (removedPinsByThread.get(threadKey) !== bucket) return;
        removedPinsByThread.delete(threadKey);
        notifyRemovedPinsListeners();
      }, BOT_PIN_UNDO_WINDOW_MS);
    }
  }
  notifyRemovedPinsListeners();
}

function getOrCreateRemovedPinsBucket(threadKey: string): RemovedPinsBucket {
  const existing = removedPinsByThread.get(threadKey);
  if (existing) return existing;
  return { snapshot: EMPTY_REMOVED_PINS_SNAPSHOT, timer: null };
}

function beginBotPinAction(threadKey: string): boolean {
  const bucket = getOrCreateRemovedPinsBucket(threadKey);
  if (bucket.snapshot.busy) return false;
  commitRemovedPinsBucket(threadKey, bucket, {
    pins: bucket.snapshot.pins,
    busy: true,
  });
  return true;
}

function abortBotPinAction(threadKey: string) {
  const bucket = removedPinsByThread.get(threadKey);
  if (!bucket || !bucket.snapshot.busy) return;
  commitRemovedPinsBucket(threadKey, bucket, {
    pins: bucket.snapshot.pins,
    busy: false,
  });
}

function completeBotPinRemoval(threadKey: string, pin: OrchestrationV2BotPin) {
  const bucket = getOrCreateRemovedPinsBucket(threadKey);
  const nextPins = [...bucket.snapshot.pins.filter((item) => item.id !== pin.id), pin];
  commitRemovedPinsBucket(threadKey, bucket, {
    pins: nextPins,
    busy: false,
  });
}

function completeBotPinRestore(threadKey: string, pinId: string) {
  const bucket = removedPinsByThread.get(threadKey);
  if (!bucket) return;
  const nextPins = bucket.snapshot.pins.filter((item) => item.id !== pinId);
  commitRemovedPinsBucket(threadKey, bucket, {
    pins: nextPins,
    busy: false,
  });
}

export function clearRemovedBotPins() {
  for (const bucket of removedPinsByThread.values()) {
    clearBucketTimer(bucket);
  }
  if (removedPinsByThread.size === 0) return;
  removedPinsByThread.clear();
  notifyRemovedPinsListeners();
}

function subscribeRemovedBotPins(onChange: () => void) {
  removedPinsListeners.add(onChange);
  return () => {
    removedPinsListeners.delete(onChange);
  };
}

function useRemovedBotPinsState(threadKey: string): RemovedPinsSnapshot {
  return useSyncExternalStore(
    subscribeRemovedBotPins,
    () => removedPinsByThread.get(threadKey)?.snapshot ?? EMPTY_REMOVED_PINS_SNAPSHOT,
    () => EMPTY_REMOVED_PINS_SNAPSHOT,
  );
}

interface ThreadDetailsBotPinsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onJumpToPin?: (pin: OrchestrationV2BotPin) => void;
}

function useBotPinAge(createdAt: DateTime.Utc): {
  readonly label: string;
  readonly stale: boolean;
} {
  const resolve = useMessages();
  const iso = DateTime.formatIso(createdAt);
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilBotPinAgeChange(createdAt);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const getSnapshot = () => {
    const nowMs = Date.now();
    const elapsedMs = relativeTimeElapsedMs(iso, nowMs) ?? 0;
    const stale = isBotPinStale(createdAt, nowMs);
    return `${elapsedMs}:${stale ? "1" : "0"}`;
  };
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const separatorIndex = snapshot.indexOf(":");
  const elapsedMs = Number(snapshot.slice(0, separatorIndex));
  const stale = snapshot.slice(separatorIndex + 1) === "1";
  const label = formatRelativeElapsed(elapsedMs, resolve).value;
  return { label, stale };
}

function BotPinRow(props: {
  readonly pin: OrchestrationV2BotPin;
  readonly canUpdatePins: boolean;
  readonly busy: boolean;
  readonly onJump: (pin: OrchestrationV2BotPin) => void;
  readonly onDone: (pin: OrchestrationV2BotPin) => void;
}) {
  const gt = useGT();
  const { pin, canUpdatePins } = props;
  const { label: ageLabel, stale } = useBotPinAge(pin.createdAt);

  return (
    <li className="group relative flex items-center rounded-lg" data-bot-pin-id={pin.id}>
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              multiline
              className="items-start"
              onClick={() => props.onJump(pin)}
            />
          }
        >
          <PinIcon aria-hidden className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "mt-0.5")} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="line-clamp-2 text-sm font-medium leading-4 text-foreground/85">
              {pin.title}
            </span>
            {pin.detail ? (
              <span className="line-clamp-2 text-2xs font-normal leading-4 text-muted-foreground">
                {pin.detail}
              </span>
            ) : null}
          </span>
          <span
            data-pin-stale={stale || undefined}
            className={cn(
              "mt-0.5 shrink-0 text-2xs font-normal leading-4 tabular-nums transition-opacity",
              stale ? "text-warning-foreground" : "text-muted-foreground/80",
              canUpdatePins &&
                "[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0 pointer-coarse:me-6 [@media(hover:none)]:me-6",
            )}
          >
            {ageLabel}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left" className="max-w-72">
          <p className="font-medium text-foreground">{pin.title}</p>
          {pin.detail ? <p className="mt-0.5 text-muted-foreground">{pin.detail}</p> : null}
          <p className="mt-1 text-2xs text-muted-foreground">
            <T>Jump to pinned message</T>
          </p>
        </TooltipPopup>
      </Tooltip>
      {canUpdatePins ? (
        <div className="pointer-events-none absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`Mark "${{ title: pin.title }}" done`}
                disabled={props.busy}
                onClick={() => props.onDone(pin)}
              />
            }
            label={
              <>
                <T>Done</T>
              </>
            }
            side="left"
          >
            <CheckIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        </div>
      ) : null}
    </li>
  );
}

/** Bookmarks to specific points in a bot thread. Hidden for normal threads and empty pin lists. */
export function ThreadDetailsBotPins(props: ThreadDetailsBotPinsProps) {
  const gt = useGT();
  const m = useMessages();
  const threadKey = `${props.environmentId}:${props.threadId}`;
  const activeThreadRef = scopeThreadRef(props.environmentId, props.threadId);
  const thread = useQuietThreadShell(activeThreadRef);
  const canUpdatePins = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const updateBotPins = useOrchestrationCommand(threadEnvironment.updateBotPins, {
    reportFailure: false,
  });
  const { pins: removedPins, busy } = useRemovedBotPinsState(threadKey);

  const pins = thread?.bot?.pins ?? [];
  const activePinIds = new Set(pins.map((pin) => pin.id));
  // Drop stale undo snapshots if the same pin id was recreated by the bot or another client.
  const latestRemovedPin = removedPins.findLast((pin) => !activePinIds.has(pin.id)) ?? null;
  const canUndo = canUpdatePins && latestRemovedPin !== null;
  if (thread?.bot === undefined || (pins.length === 0 && !canUndo)) {
    return null;
  }

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  };

  const handleJump = (pin: OrchestrationV2BotPin) => {
    if (props.onJumpToPin) {
      props.onJumpToPin(pin);
    } else {
      requestBotPinJump(activeThreadRef, pin);
    }
    useRightPanelStore.getState().setThreadPanelOpen(activeThreadRef, "popover", false);
  };

  const handleUndo = async (pin: OrchestrationV2BotPin) => {
    if (!beginBotPinAction(threadKey)) return;
    const result = await updateBotPins({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        action: "pin",
        id: pin.id,
        title: pin.title,
        ...(pin.detail === undefined ? {} : { detail: pin.detail }),
        ...(pin.runId === undefined ? {} : { runId: pin.runId }),
        ...(pin.messageId === undefined ? {} : { messageId: pin.messageId }),
        pinCreatedAt: pin.createdAt,
      },
    });
    if (result._tag === "Failure") {
      abortBotPinAction(threadKey);
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(m(msg("Could not restore pin")), squashAtomCommandFailure(result));
      }
      return;
    }
    completeBotPinRestore(threadKey, pin.id);
  };

  const handleDone = async (pin: OrchestrationV2BotPin) => {
    if (!beginBotPinAction(threadKey)) return;
    const result = await updateBotPins({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        action: "unpin",
        id: pin.id,
      },
    });
    if (result._tag === "Failure") {
      abortBotPinAction(threadKey);
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(m(msg("Could not remove pin")), squashAtomCommandFailure(result));
      }
      return;
    }
    completeBotPinRemoval(threadKey, pin);
  };

  const undoButton =
    canUndo && latestRemovedPin !== null ? (
      <SharedTooltipTrigger
        render={
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="meta"
            tone="primary"
            disabled={busy}
            onClick={() => void handleUndo(latestRemovedPin)}
          />
        }
        label={gt`Restore "${{ title: latestRemovedPin.title }}"`}
        side="left"
      >
        <Undo2Icon aria-hidden className="size-3" />
        <T>Undo</T>
      </SharedTooltipTrigger>
    ) : null;

  return (
    <TooltipProvider>
      <ThreadDetailsSection
        headingId="thread-details-bot-pins-heading"
        title={gt({ context: "thread details section: bot pinned handoffs" })`Pins`}
        actions={
          <div className="flex items-center gap-1.5">
            {pins.length > 0 ? undoButton : null}
            <span
              data-testid="thread-details-bot-pins-count"
              className="text-2xs font-medium text-muted-foreground tabular-nums"
            >
              {pins.length}
            </span>
          </div>
        }
      >
        {pins.length > 0 ? (
          <ul
            data-thread-details-pins-list
            className="m-0 flex max-h-60 list-none flex-col overflow-y-auto p-0"
          >
            {pins.map((pin) => (
              <BotPinRow
                key={pin.id}
                pin={pin}
                canUpdatePins={canUpdatePins}
                busy={busy}
                onJump={handleJump}
                onDone={(item) => void handleDone(item)}
              />
            ))}
          </ul>
        ) : (
          <div
            data-testid="thread-details-bot-pins-empty-undo"
            className="flex h-8 min-w-0 items-center justify-between gap-2 px-2.5 text-xs text-muted-foreground"
          >
            <span role="status" className="min-w-0 truncate">
              <T>Pin removed</T>
            </span>
            {undoButton}
          </div>
        )}
      </ThreadDetailsSection>
    </TooltipProvider>
  );
}
