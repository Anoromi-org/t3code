/**
 * Lives outside components because the Agents panel, the mini player host and
 * the player all read it. Fed by the shared SSE stream; polling is only a
 * fallback for when EventSource is missing or keeps failing to open.
 */
import type { DesktopHyprnavAgent } from "@t3tools/contracts/ipc";
import { msg, type Msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "./environments/primary/target";
import { type HyprnavStreamEventName, subscribeHyprnavEventStream } from "./hyprnavEventStream";
import type { MessageResolver } from "./i18n/messages";
import { mSource } from "gt-react";

/**
 * Electron exposes hyprnav through the preload bridge. In a browser on the
 * same machine the server's loopback-only /api/hyprnav routes stand in.
 */
interface HyprnavClient {
  /** Null when this client cannot reach hyprnav at all (e.g. not a loopback host). */
  readonly list: () => Promise<ReadonlyArray<DesktopHyprnavAgent> | null>;
  readonly screencast: (address: string) => Promise<unknown>;
  readonly goto: (env: string, slot: number) => Promise<unknown>;
}

function resolveHyprnavClient(): HyprnavClient | null {
  const bridge = typeof window !== "undefined" ? window.desktopBridge : undefined;
  if (bridge?.listHyprnavAgents) {
    return {
      list: () => bridge.listHyprnavAgents!(),
      screencast: (address) =>
        bridge.requestHyprnavScreencast?.({ address }) ?? Promise.resolve(null),
      goto: (env, slot) => bridge.gotoHyprnavAgent?.({ env, slot }) ?? Promise.resolve(null),
    };
  }
  if (typeof window === "undefined") return null;
  const post = (path: string, body: unknown) =>
    fetch(resolvePrimaryEnvironmentHttpUrl(path), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    list: async () => {
      const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/hyprnav/agents"));
      // 404: an older server, or a host the loopback-only routes refuse.
      if (response.status === 404) return null;
      if (!response.ok) return [];
      return (await response.json()) as ReadonlyArray<DesktopHyprnavAgent>;
    },
    screencast: (address) => post("/api/hyprnav/screencast", { address }),
    goto: (env, slot) => post("/api/hyprnav/goto", { env, slot }),
  };
}

export const hyprnavClient = resolveHyprnavClient();

interface DesktopAgentStateVisual {
  readonly dotClass: string;
  readonly label: string;
}

interface DesktopAgentStateEntry {
  readonly dotClass: string;
  readonly label: string | Msg;
}

const IDLE_VISUAL: DesktopAgentStateEntry = {
  dotClass: "bg-muted-foreground/50",
  label: msg({ context: "desktop agent state" })`Idle`,
};

const STATE_VISUALS: Readonly<Record<string, DesktopAgentStateEntry>> = {
  working: { dotClass: "bg-info", label: msg({ context: "desktop agent state" })`Working` },
  waiting_for_user: { dotClass: "bg-warning", label: msg("Needs you") },
  idle: IDLE_VISUAL,
  finished: {
    dotClass: "bg-muted-foreground/60",
    label: msg({ context: "desktop agent state" })`Finished`,
  },
};

/** How a registry state is spelled and coloured wherever an agent is shown. */
export function desktopAgentStateVisual(
  state: string,
  resolve: MessageResolver = mSource,
): DesktopAgentStateVisual {
  const visual = STATE_VISUALS[state] ?? IDLE_VISUAL;
  return { dotClass: visual.dotClass, label: resolve(visual.label) };
}

export interface DesktopAgentsSnapshot {
  readonly agents: ReadonlyArray<DesktopHyprnavAgent> | null;
  /** Upstream daemon health as reported by the server; true until told otherwise. */
  readonly connected: boolean;
}

const EMPTY_SNAPSHOT: DesktopAgentsSnapshot = { agents: null, connected: true };

const POLL_INTERVAL_MS = 1500;

let snapshot: DesktopAgentsSnapshot = EMPTY_SNAPSHOT;
const storeListeners = new Set<() => void>();
let subscriberCount = 0;
let releaseStream: (() => void) | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function publish(next: Partial<DesktopAgentsSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  // Copying is deliberate: a listener may unsubscribe while being notified.
  for (const listener of Array.from(storeListeners)) listener();
}

function startPolling(): void {
  const client = hyprnavClient;
  if (pollTimer !== null || !client) return;
  const tick = () => {
    client
      .list()
      .then((next) => {
        if (next === null) {
          // Nothing will change by asking again.
          stopPolling();
          publish({ agents: [], connected: true });
          return;
        }
        publish({ agents: next, connected: true });
      })
      .catch(() => publish({ agents: [] }));
  };
  tick();
  pollTimer = setInterval(tick, POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (pollTimer === null) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

function handleStreamEvent(name: HyprnavStreamEventName, data: string): void {
  try {
    if (name === "agents") {
      const payload = JSON.parse(data) as { agents?: ReadonlyArray<DesktopHyprnavAgent> };
      if (Array.isArray(payload.agents)) publish({ agents: payload.agents });
    } else if (name === "status") {
      const payload = JSON.parse(data) as { connected?: boolean };
      if (typeof payload.connected === "boolean") publish({ connected: payload.connected });
    }
  } catch {
    // A malformed line is the daemon's problem; keep the last good value.
  }
}

function openSource(): void {
  releaseStream = subscribeHyprnavEventStream({
    onOpen: stopPolling,
    onEvent: handleStreamEvent,
    onUnavailable: () => {
      publish({ connected: true });
      startPolling();
    },
  });
}

function closeSource(): void {
  stopPolling();
  releaseStream?.();
  releaseStream = null;
  snapshot = EMPTY_SNAPSHOT;
}

function subscribeToDesktopAgents(listener: () => void): () => void {
  storeListeners.add(listener);
  subscriberCount += 1;
  if (subscriberCount === 1 && hyprnavClient) openSource();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    storeListeners.delete(listener);
    subscriberCount -= 1;
    if (subscriberCount === 0) closeSource();
  };
}

function readSnapshot(): DesktopAgentsSnapshot {
  return snapshot;
}

function readServerSnapshot(): DesktopAgentsSnapshot {
  return EMPTY_SNAPSHOT;
}

export function useDesktopAgents(): DesktopAgentsSnapshot {
  return useSyncExternalStore(subscribeToDesktopAgents, readSnapshot, readServerSnapshot);
}

/** Running agents only: idle sessions boot with MCP and finished ones linger until daemon restart. */
export function runningAgents(
  agents: ReadonlyArray<DesktopHyprnavAgent> | null,
): ReadonlyArray<DesktopHyprnavAgent> | null {
  return (
    agents?.filter((agent) => agent.state === "working" || agent.state === "waiting_for_user") ??
    null
  );
}
