import {
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type MessageId,
} from "@t3tools/contracts/baseSchemas";
import type {
  MonitorBotWatchEntry,
  MonitorBotWatchKind,
  MonitorBotWatchRelationship,
  OrchestrationV2AppThread,
  OrchestrationV2Notification,
  OrchestrationV2ThreadBotConfig,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export const BOT_WATCH_MESSAGE_ID_PREFIX = "message:bot-watch:";

export function hasActionablePendingRequest(
  shell: Pick<OrchestrationV2ThreadShell, "pendingRuntimeRequest">,
): boolean {
  return (
    shell.pendingRuntimeRequest !== null && shell.pendingRuntimeRequest.kind !== "auth_refresh"
  );
}

export function isBotShellBusy(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.activeRunId !== null ||
    shell.status === "queued" ||
    shell.status === "preparing" ||
    shell.status === "starting" ||
    shell.status === "running"
  );
}

/**
 * Skips routine turn-finished wakes while a watched thread is still actively executing or
 * waiting on its own completion-holding background work (delegated subagents, background tasks,
 * awaited commands/PR watches, or queued follow-ups). Never skips threads needing human/bot input.
 */
export function shouldSkipCompletedTurnWake(
  shell: OrchestrationV2ThreadShell,
  hasReadyQueuedRun = false,
): boolean {
  if (hasActionablePendingRequest(shell)) return false;
  if (backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? [])) return false;
  if (
    hasReadyQueuedRun ||
    shell.activeRunId !== null ||
    shell.status === "queued" ||
    shell.status === "preparing" ||
    shell.status === "starting" ||
    shell.status === "running" ||
    shell.status === "waiting"
  ) {
    return true;
  }
  if (shell.blockedOnThreadWait === true) return true;
  if ((shell.runningSubagentCount ?? 0) > 0) return true;
  return backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);
}

export function botMatchesThread(
  bot: OrchestrationV2ThreadBotConfig,
  thread: Pick<OrchestrationV2AppThread, "id" | "projectId">,
): MonitorBotWatchRelationship | null {
  if (bot.watchedThreadIds.includes(thread.id)) return "watched";
  if (bot.ignoredThreadIds.includes(thread.id)) return null;
  if (bot.subscription.kind === "all_projects") return "subscribed";
  if (
    bot.subscription.kind === "projects" &&
    bot.subscription.projectIds.includes(thread.projectId)
  ) {
    return "subscribed";
  }
  return null;
}

export function isBotWatchPendingRequestKind(kind: MonitorBotWatchKind): boolean {
  return (
    kind === "pending_user_input" ||
    kind === "pending_approval" ||
    kind === "unresolved_user_input_followup" ||
    kind === "unresolved_approval_followup"
  );
}

export function isBotWatchTrigger(trigger: {
  readonly messageId?: MessageId | undefined;
  readonly notification?: OrchestrationV2Notification | undefined;
}): boolean {
  if (
    trigger.notification?.source.kind === "monitor" &&
    (trigger.notification.source.botWatch?.length ?? 0) > 0
  ) {
    return true;
  }
  return trigger.messageId?.startsWith(BOT_WATCH_MESSAGE_ID_PREFIX) === true;
}

const LEGACY_THREAD_PROJECT_PATTERN = /\(threadId:\s*([^,\s)]+),\s*projectId:\s*([^)\s]+)\)/;
const LEGACY_TITLE_PATTERN = /(?:Title:|watched thread)\s*"([^"]*)"/;
const LEGACY_RUN_PATTERN = /\(run\s+([^)\s]+)\)/;
const LEGACY_REQUEST_PATTERN = /\(requestId\s+([^)\s]+)\)/;

function parseLegacyBotWatchEntry(text: string): MonitorBotWatchEntry | null {
  if (!text.startsWith("[Bot watch]")) return null;
  const threadProjectMatch = LEGACY_THREAD_PROJECT_PATTERN.exec(text);
  const rawThreadId = threadProjectMatch?.[1]?.trim();
  const rawProjectId = threadProjectMatch?.[2]?.trim();
  if (!rawThreadId || !rawProjectId) return null;

  const title = LEGACY_TITLE_PATTERN.exec(text)?.[1] ?? rawThreadId;
  const runId = LEGACY_RUN_PATTERN.exec(text)?.[1]?.trim();
  const requestId = LEGACY_REQUEST_PATTERN.exec(text)?.[1]?.trim();
  const isFollowup = text.includes("[Bot watch] Follow-up:");
  let kind: MonitorBotWatchKind;
  if (isFollowup) {
    kind = text.includes("awaiting user input")
      ? "unresolved_user_input_followup"
      : "unresolved_approval_followup";
  } else if (text.includes("is awaiting user input")) {
    kind = "pending_user_input";
  } else if (text.includes("needs approval")) {
    kind = "pending_approval";
  } else if (text.includes("failed (run ")) {
    kind = "turn_failed";
  } else {
    kind = "turn_finished";
  }
  const relationship: MonitorBotWatchRelationship =
    isFollowup || text.includes("This thread is on your waiting list.") ? "watched" : "subscribed";

  return {
    sourceThreadId: ThreadId.make(rawThreadId),
    sourceProjectId: ProjectId.make(rawProjectId),
    sourceThreadTitle: title,
    kind,
    relationship,
    ...(runId ? { runId: RunId.make(runId) } : {}),
    ...(requestId ? { requestId: RuntimeRequestId.make(requestId) } : {}),
  };
}

export function extractBotWatchEntries(message: {
  readonly id: MessageId;
  readonly text: string;
  readonly notification?: OrchestrationV2Notification | undefined;
}): ReadonlyArray<MonitorBotWatchEntry> {
  if (message.notification?.source.kind === "monitor") {
    const structured = message.notification.source.botWatch;
    if (structured !== undefined && structured.length > 0) return structured;
    if (message.id.startsWith(BOT_WATCH_MESSAGE_ID_PREFIX)) {
      const legacy = parseLegacyBotWatchEntry(message.text);
      return legacy === null ? [] : [legacy];
    }
  }
  return [];
}

function botWatchEntryKey(entry: MonitorBotWatchEntry): string {
  if (isBotWatchPendingRequestKind(entry.kind)) {
    return `${entry.sourceThreadId}:request:${entry.requestId ?? entry.kind}`;
  }
  return `${entry.sourceThreadId}:turn`;
}

/**
 * Coalesces bot-watch updates across all watched threads into one pending batch:
 * at most one turn update per watched thread (keeping the latest) plus each distinct
 * pending request by requestId so turn updates never stack and concurrent pending
 * requests never overwrite one another.
 */
export function mergeBotWatchEntries(
  existing: ReadonlyArray<MonitorBotWatchEntry>,
  incoming: ReadonlyArray<MonitorBotWatchEntry>,
): ReadonlyArray<MonitorBotWatchEntry> {
  const merged = new Map<string, MonitorBotWatchEntry>();
  for (const entry of existing) {
    merged.set(botWatchEntryKey(entry), entry);
  }
  for (const entry of incoming) {
    merged.set(botWatchEntryKey(entry), entry);
  }
  return [...merged.values()];
}

/**
 * Once live shells confirm a thread's pending request is still open, drop any redundant
 * `turn_finished` entry for that same thread so the bot focuses on the blocking request.
 */
export function collapseTurnFinishedUnderPendingRequest(
  entries: ReadonlyArray<MonitorBotWatchEntry>,
): ReadonlyArray<MonitorBotWatchEntry> {
  const threadsWithPendingRequest = new Set(
    entries
      .filter((entry) => isBotWatchPendingRequestKind(entry.kind))
      .map((entry) => entry.sourceThreadId),
  );
  if (threadsWithPendingRequest.size === 0) return entries;
  return entries.filter(
    (entry) =>
      entry.kind !== "turn_finished" || !threadsWithPendingRequest.has(entry.sourceThreadId),
  );
}

export function botWatchEntriesEqual(
  left: ReadonlyArray<MonitorBotWatchEntry>,
  right: ReadonlyArray<MonitorBotWatchEntry>,
): boolean {
  if (left.length !== right.length) return false;
  return left.every((a, index) => {
    const b = right[index];
    return (
      b !== undefined &&
      a.sourceThreadId === b.sourceThreadId &&
      a.sourceProjectId === b.sourceProjectId &&
      a.sourceThreadTitle === b.sourceThreadTitle &&
      a.kind === b.kind &&
      a.relationship === b.relationship &&
      a.runId === b.runId &&
      a.requestId === b.requestId
    );
  });
}

function formatSingleEntryWake(entry: MonitorBotWatchEntry): {
  readonly summary: string;
  readonly text: string;
} {
  if (entry.kind === "unresolved_user_input_followup") {
    return {
      summary: `${entry.sourceThreadTitle}: Still awaiting user input`,
      text: `[Bot watch] Follow-up: watched thread "${entry.sourceThreadTitle}" (threadId: ${entry.sourceThreadId}, projectId: ${entry.sourceProjectId}) is still awaiting user input (requestId ${entry.requestId ?? "unknown"}) after your previous turn finished. Read it with t3_pending_request action read, threadId ${entry.sourceThreadId}, and requestId ${entry.requestId ?? "unknown"}. Answer it with t3_pending_request action respond (using answers or answerItems) when your instructions cover it, or call t3_bot_ask_user now so the user is prompted.`,
    };
  }
  if (entry.kind === "unresolved_approval_followup") {
    return {
      summary: `${entry.sourceThreadTitle}: Still waiting for approval`,
      text: `[Bot watch] Follow-up: watched thread "${entry.sourceThreadTitle}" (threadId: ${entry.sourceThreadId}, projectId: ${entry.sourceProjectId}) is still waiting for approval (requestId ${entry.requestId ?? "unknown"}) after your previous turn finished. Approvals cannot be answered with t3_pending_request; call t3_bot_ask_user now so the user is notified to open the thread and approve or decline it.`,
    };
  }

  let summaryTail: string;
  let detailPrompt: string;
  switch (entry.kind) {
    case "turn_failed":
      summaryTail = "Thread failed";
      detailPrompt = `Thread "${entry.sourceThreadId}" failed${entry.runId === undefined ? "" : ` (run ${entry.runId})`}.`;
      break;
    case "turn_finished":
      summaryTail = "Thread finished a turn";
      detailPrompt = `Thread "${entry.sourceThreadId}" finished a turn${entry.runId === undefined ? "" : ` (run ${entry.runId})`}.`;
      break;
    case "pending_user_input":
      summaryTail = "Thread is awaiting user input";
      detailPrompt = `Thread "${entry.sourceThreadId}" is awaiting user input (requestId ${entry.requestId ?? "unknown"}). Read it with t3_pending_request action read, threadId ${entry.sourceThreadId}, and requestId ${entry.requestId ?? "unknown"}.`;
      break;
    case "pending_approval":
      summaryTail = "Thread needs approval";
      detailPrompt = `Thread "${entry.sourceThreadId}" needs approval (requestId ${entry.requestId ?? "unknown"}). Read it with t3_pending_request action read, threadId ${entry.sourceThreadId}, and requestId ${entry.requestId ?? "unknown"}.`;
      break;
  }

  const relationshipNote =
    entry.relationship === "watched"
      ? "This thread is on your waiting list."
      : "This thread is in your subscribed scope and not yet triaged; call t3_bot_watchlist with action watch to track it or ignore to stop waking on it.";

  return {
    summary: `${entry.sourceThreadTitle}: ${summaryTail}`,
    text: [
      `[Bot watch] ${detailPrompt}`,
      `Title: "${entry.sourceThreadTitle}" (threadId: ${entry.sourceThreadId}, projectId: ${entry.sourceProjectId}).`,
      relationshipNote,
      "Read it with t3_thread_read if needed. Handle or steer it quietly when your instructions cover it; otherwise call t3_bot_ask_user with a concise question and options for the user.",
    ].join(" "),
  };
}

function formatBatchedBullet(entry: MonitorBotWatchEntry): string {
  const relationship =
    entry.relationship === "watched"
      ? "watched"
      : "subscribed, untriaged; call t3_bot_watchlist watch/ignore";
  let detail: string;
  switch (entry.kind) {
    case "turn_finished":
      detail = `finished a turn${entry.runId === undefined ? "" : ` (run ${entry.runId})`}`;
      break;
    case "turn_failed":
      detail = `failed${entry.runId === undefined ? "" : ` (run ${entry.runId})`}`;
      break;
    case "pending_user_input":
      detail = `is awaiting user input (requestId ${entry.requestId ?? "unknown"}; read/respond via t3_pending_request)`;
      break;
    case "pending_approval":
      detail = `needs approval (requestId ${entry.requestId ?? "unknown"}; call t3_bot_ask_user to notify the user)`;
      break;
    case "unresolved_user_input_followup":
      detail = `is still awaiting user input (requestId ${entry.requestId ?? "unknown"}; answer via t3_pending_request with answers/answerItems or call t3_bot_ask_user)`;
      break;
    case "unresolved_approval_followup":
      detail = `is still waiting for approval (requestId ${entry.requestId ?? "unknown"}; call t3_bot_ask_user to notify the user)`;
      break;
  }
  return `- "${entry.sourceThreadTitle}" (threadId: ${entry.sourceThreadId}, projectId: ${entry.sourceProjectId}) [${relationship}]: ${detail}.`;
}

export function formatBotWatchWake(
  entries: readonly [MonitorBotWatchEntry, ...Array<MonitorBotWatchEntry>],
): {
  readonly summary: string;
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
} {
  if (entries.length === 1) {
    const single = formatSingleEntryWake(entries[0]);
    return {
      summary: single.summary,
      text: single.text,
      notification: {
        source: { kind: "monitor", botWatch: [...entries] },
        outcome: "updated",
        summary: single.summary,
      },
    };
  }

  const uniqueThreads = new Set(entries.map((entry) => entry.sourceThreadId)).size;
  const header =
    uniqueThreads === 1
      ? `[Bot watch] 1 watched thread has ${entries.length} updates:`
      : `[Bot watch] ${uniqueThreads} watched threads have updates:`;
  const summary =
    uniqueThreads === 1
      ? `${entries[0].sourceThreadTitle}: ${entries.length} updates`
      : `${uniqueThreads} watched threads updated`;
  const text = [
    header,
    ...entries.map(formatBatchedBullet),
    "Read threads with t3_thread_read if needed. Handle or steer them quietly when your instructions cover them; otherwise call t3_bot_ask_user with a concise question and options for the user.",
  ].join("\n");

  return {
    summary,
    text,
    notification: {
      source: { kind: "monitor", botWatch: [...entries] },
      outcome: "updated",
      summary,
    },
  };
}
