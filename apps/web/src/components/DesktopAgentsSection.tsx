/**
 * "Watch" opens a live PipeWire view of an agent's window with no share
 * picker: the desktop pre-answers the portal picker with the window address
 * before calling getDisplayMedia.
 */
import type { DesktopHyprnavAgent } from "@t3tools/contracts/ipc";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, Eye, EyeOff, MoveRight, WifiOff } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import {
  desktopAgentStateVisual,
  hyprnavClient,
  runningAgents,
  useDesktopAgents,
} from "../desktopAgentsStore";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";

/** The Watch view: the agent's window as a portal MediaStream. */
function AgentPortal({
  stream,
  error,
  onClose,
}: {
  stream: MediaStream | null;
  error: string | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const videoRef = useRef<HTMLVideoElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the MediaStream to the video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => {});
    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-black">
      <video
        ref={videoRef}
        muted
        playsInline
        className="block aspect-video w-full object-contain"
      />
      {error ? (
        <div className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs text-muted-foreground">
          <T>
            Live view unavailable: <Var>{error}</Var>
          </T>
        </div>
      ) : null}
      <div className="absolute top-1.5 right-1.5">
        <Button variant="overlay" size="icon-xs" onClick={onClose} aria-label={gt`Stop watching`}>
          <EyeOff aria-hidden className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function AgentRow({ agent }: { agent: DesktopHyprnavAgent }) {
  const [watching, setWatching] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Bumped on every start and stop, so a capture that resolves late is dropped. */
  const requestRef = useRef(0);
  const gt = useGT();
  const resolveMessage = useMessages();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the portal capture tracks on unmount
  useEffect(
    () => () => {
      requestRef.current += 1;
      const current = streamRef.current;
      streamRef.current = null;
      if (current) for (const track of current.getTracks()) track.stop();
    },
    [],
  );

  const visual = desktopAgentStateVisual(agent.state, resolveMessage);
  const target = agent.current_target;
  const canWatch = Boolean(target);
  const rowDisabled = !watching && !canWatch;

  const stopStream = () => {
    requestRef.current += 1;
    const current = streamRef.current;
    streamRef.current = null;
    setStream(null);
    if (current) for (const track of current.getTracks()) track.stop();
  };

  const stopWatching = () => {
    setWatching(false);
    setError(null);
    stopStream();
  };

  const goThere = () => {
    void hyprnavClient?.goto(agent.environment_id, agent.slot_index);
  };

  /**
   * Not awaited: awaiting spends the click's transient user activation and
   * getDisplayMedia fails with NotAllowedError. Posting on pointer-down gets
   * the pre-answer (valid 15 s) on disk before the click handler runs.
   */
  const preAnswer = () => {
    if (!target || watching) return;
    void hyprnavClient?.screencast(target);
  };

  const toggleWatch = () => {
    if (watching) {
      stopWatching();
      return;
    }
    if (!target) return;
    setWatching(true);
    setError(null);
    void hyprnavClient?.screencast(target);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError(gt`Screen capture is unavailable in this browser.`);
      return;
    }
    requestRef.current += 1;
    const request = requestRef.current;
    navigator.mediaDevices
      .getDisplayMedia({ video: true, audio: false })
      .then((next) => {
        if (request !== requestRef.current) {
          for (const track of next.getTracks()) track.stop();
          return;
        }
        const onEnded = () => {
          if (streamRef.current !== next) return;
          setWatching(false);
          setError(null);
          stopStream();
        };
        for (const track of next.getTracks()) {
          track.addEventListener("ended", onEnded, { once: true });
        }
        streamRef.current = next;
        setStream(next);
      })
      .catch((cause: unknown) => {
        if (request !== requestRef.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  };

  const subtitle = [
    watching ? gt`Watching` : null,
    visual.label,
    agent.last_action,
    agent.action_count > 0
      ? gt`${plural(
          { count: agent.action_count },
          {
            one: part`${{ count: agent.action_count }} action`,
            other: part`${{ count: agent.action_count }} actions`,
          },
        )}`
      : null,
    gt`workspace ${{ workspace: agent.workspace_id }}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="flex flex-col">
      <div className="group relative flex items-center rounded-lg">
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              multiline
              disabled={rowDisabled}
              aria-pressed={watching}
              data-pressed={watching ? "" : undefined}
              onPointerDown={preAnswer}
              onClick={toggleWatch}
            />
          }
          label={watching ? gt`Stop watching` : gt`Watch live view`}
          side="left"
          disabled={rowDisabled}
        >
          {watching ? (
            <Eye aria-hidden className="size-4 shrink-0 text-primary" />
          ) : (
            <span aria-hidden className="inline-flex size-4 shrink-0 items-center justify-center">
              <span className={cn("size-2 rounded-full", visual.dotClass)} />
            </span>
          )}
          {/* The end padding keeps text clear of the hover Go there button. */}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 pe-6">
            <span className="truncate text-sm font-medium leading-4 text-foreground/85">
              {agent.label}
            </span>
            <span className="truncate text-2xs font-normal leading-4 text-muted-foreground">
              {subtitle}
            </span>
          </span>
        </SharedTooltipTrigger>
        <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`Go to ${{ agent: agent.label }}`}
                onClick={goThere}
              />
            }
            label={gt`Go there`}
            side="left"
          >
            <MoveRight aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        </div>
      </div>
      {watching ? (
        <div className="mt-1.5 mb-1">
          <AgentPortal stream={stream} error={error} onClose={stopWatching} />
        </div>
      ) : null}
    </li>
  );
}

function DesktopAgentsContent({
  agents,
  connected,
}: {
  agents: ReadonlyArray<DesktopHyprnavAgent>;
  connected: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const gt = useGT();
  const headingId = useId();
  const listId = useId();
  const disconnectedMessage = gt`Lost the connection to hyprnav; this list may be stale.`;

  return (
    <section
      aria-labelledby={headingId}
      className="border-border/65 px-2 py-2 group-has-[[data-thread-details-block]:not(:empty)]/details-items:border-t"
    >
      <div className="flex items-center gap-1">
        <h3 className="min-w-0 flex-1">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            onClick={() => setExpanded((value) => !value)}
            className="justify-between"
          >
            <span
              id={headingId}
              className="min-w-0 truncate text-2xs font-medium text-muted-foreground"
            >
              <T>Desktop agents</T>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
              <span className="text-2xs font-medium tabular-nums">{agents.length}</span>
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
              />
            </span>
          </ThreadDetailsControl>
        </h3>
        {!connected ? (
          <SharedTooltipTrigger
            render={
              <span
                role="img"
                tabIndex={0}
                aria-label={disconnectedMessage}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-warning outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
            label={disconnectedMessage}
            side="left"
          >
            <WifiOff aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {expanded ? (
        <ul
          id={listId}
          data-thread-details-desktop-agents-list
          className="m-0 list-none p-0 pt-0.5"
        >
          {agents.map((agent) => (
            <AgentRow key={agent.agent_id} agent={agent} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Returns null when the bridge is absent (browser build, other platforms) or no agents are running. */
export function DesktopAgentsSection() {
  const { agents: all, connected } = useDesktopAgents();
  const agents = runningAgents(all);
  if (!agents || agents.length === 0) {
    return null;
  }
  return <DesktopAgentsContent agents={agents} connected={connected} />;
}
