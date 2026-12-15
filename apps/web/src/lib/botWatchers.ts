import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadBotConfig } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

export interface ManagingBotSummary {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly bot: OrchestrationV2ThreadBotConfig;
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
