import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadBotConfig } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";

export interface ManagingBotSummary {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly bot: OrchestrationV2ThreadBotConfig;
}

export interface BlockedWatchedThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly requestId: RuntimeRequestId;
  readonly requestKind: "user_input" | "approval";
}

export function buildManagingBotMap(
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "title" | "archivedAt" | "bot">
  >,
): ReadonlyMap<string, ManagingBotSummary> {
  const map = new Map<string, ManagingBotSummary>();
  for (const thread of threads) {
    if (thread.bot === undefined || thread.archivedAt !== null) continue;
    const summary: ManagingBotSummary = {
      environmentId: thread.environmentId,
      id: thread.id,
      title: thread.title,
      bot: thread.bot,
    };
    for (const watchedId of thread.bot.watchedThreadIds) {
      const key = `${thread.environmentId}:${watchedId}`;
      if (!map.has(key)) {
        map.set(key, summary);
      }
    }
  }
  return map;
}

export function collectBlockedWatchedThreads(
  botThread: {
    readonly environmentId: EnvironmentId;
    readonly bot: OrchestrationV2ThreadBotConfig | undefined;
  },
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "title" | "archivedAt"> & {
      readonly source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
    }
  >,
): ReadonlyArray<BlockedWatchedThread> {
  const watchedIds = botThread.bot?.watchedThreadIds;
  if (watchedIds === undefined || watchedIds.length === 0) return [];
  const byId = new Map<ThreadId, (typeof threads)[number]>();
  for (const thread of threads) {
    if (thread.environmentId !== botThread.environmentId || thread.archivedAt !== null) continue;
    if (!byId.has(thread.id)) byId.set(thread.id, thread);
  }
  const blocked: Array<BlockedWatchedThread> = [];
  const seen = new Set<ThreadId>();
  for (const watchedId of watchedIds) {
    if (seen.has(watchedId)) continue;
    seen.add(watchedId);
    const watched = byId.get(watchedId);
    const pending = watched?.source.pendingRuntimeRequest;
    if (watched === undefined || pending === null || pending === undefined) continue;
    if (pending.kind === "auth_refresh") continue;
    blocked.push({
      environmentId: watched.environmentId,
      threadId: watched.id,
      title: watched.title,
      requestId: pending.id,
      requestKind: pending.kind === "user_input" ? "user_input" : "approval",
    });
  }
  return blocked;
}

export function collectBotWatchedThreadIds(
  threads: ReadonlyArray<{
    readonly archivedAt: unknown;
    readonly bot?: OrchestrationV2ThreadBotConfig | undefined;
  }>,
): ReadonlySet<ThreadId> {
  const watched = new Set<ThreadId>();
  for (const thread of threads) {
    if (thread.bot === undefined || thread.archivedAt !== null) continue;
    for (const id of thread.bot.watchedThreadIds) {
      watched.add(id);
    }
  }
  return watched;
}
