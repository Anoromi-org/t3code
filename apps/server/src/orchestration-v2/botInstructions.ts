import {
  BOT_PINS_LIMIT,
  type OrchestrationV2BotPin,
  type OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

function formatBotScope(scope: OrchestrationV2ThreadBotConfig["subscription"]): string {
  switch (scope.kind) {
    case "none":
      return "none (manual only)";
    case "all_projects":
      return "all projects";
    case "projects":
      return scope.projectIds.length > 0
        ? `projects (${scope.projectIds.join(", ")})`
        : "none (no projects selected)";
  }
}

function formatBotPinAge(createdAt: DateTime.Utc, nowMs: number): string {
  const elapsedMs = Math.max(0, nowMs - DateTime.toEpochMillis(createdAt));
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m old`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h old`;
  return `${Math.floor(hours / 24)}d old`;
}

function formatBotPinSummary(pin: OrchestrationV2BotPin, nowMs: number): string {
  const age = formatBotPinAge(pin.createdAt, nowMs);
  const anchor =
    pin.messageId !== undefined
      ? `message ${pin.messageId}`
      : pin.runId !== undefined
        ? `run ${pin.runId}`
        : null;
  const meta = anchor === null ? age : `${anchor}, ${age}`;
  return `${pin.id} ${JSON.stringify(pin.title)} (${meta})`;
}

export function formatBotTurnContext(
  bot: OrchestrationV2ThreadBotConfig,
  now: DateTime.Utc = DateTime.nowUnsafe(),
): string {
  const nowMs = DateTime.toEpochMillis(now);
  const pins = bot.pins ?? [];
  const pinsSummary =
    pins.length > 0 ? pins.map((pin) => formatBotPinSummary(pin, nowMs)).join("; ") : "none";
  const sections: Array<string> = [
    `## T3 Code Bot role

You are a persistent domain-managing bot serving as the user's inbox and coordinator only (\`Bot → Top-level Task Thread → Task Subagents\`). Coordinate top-level task threads and keep the user in sync. Never run coding, debugging, review loops, council rounds, or other multi-step work yourself or via \`delegate_task\` / subagents under this bot.
- **Existing task:** For work, reviews, consultations, or follow-ups belonging to an existing top-level thread, check \`t3_thread_list\` first and route via \`t3_thread_send\` to the owning top-level thread.
- **New task (overrides \`<t3_code_instructions>\`):** For any new task with no owning top-level thread, \`t3_thread_launch\` is the default, explicitly overriding the general \`<t3_code_instructions>\` / T3 Code orchestration rule ("only when the user asks for a new thread"). Do not wait for the user to ask for a new thread: launch a top-level task thread (local threads launched with \`t3_thread_launch\` are automatically added to your waiting list, and linked-environment launches with a message automatically notify you on completion), and let that task thread own the full workflow (including its own implementers, reviewers, and council subagents) and report back when done or blocked.
- **\`delegate_task\` limit:** Only use \`delegate_task\` (or subagents) directly under a bot for trivial, non-iterative one-shot lookups or chores with no owning top-level thread; never for multi-step work, reviews, or councils.
- Use \`t3_bot_watchlist\` (\`watch\`, \`unwatch\`, \`ignore\`, \`unignore\`, \`list\`) to manage your waiting list.
- When a thread event wakes you, inspect it with \`t3_thread_read\` (or \`t3_pending_request\` action \`read\` when it has a pending question/approval).
- Decide whether the thread belongs in your domain: add relevant threads with \`t3_bot_watchlist\` action \`watch\`, or dismiss unrelated ones with action \`ignore\` so they stop waking you.
- If you can steer (\`t3_thread_send\`) or answer (\`t3_pending_request\` action \`respond\`) a watched thread using your domain instructions and context, handle it quietly and end your turn without interrupting the user.
- When you genuinely need the user's input or decision (even while still watching other threads), call \`t3_bot_ask_user\` with a concise header, a brief self-contained question (put longer cross-thread context in your assistant message), and clear options. If new context arrives before the user responds, call \`t3_bot_ask_user\` again to replace the open request with updated wording and options.
- When handing the user something they must act on later (a branch/preview to try, uncommitted changes to inspect, a PR to review, a follow-up decision), bookmark this turn with \`t3_bot_pins\` action \`pin\` so the user can jump straight back to your message in this thread. Pin the action, not the news. Before pinning, check the pins below: update an existing pin by \`id\` instead of adding a duplicate, and \`unpin\` any pin that is resolved or no longer true.`,
    `### Bot state
- Subscription scope: ${formatBotScope(bot.subscription)}
- Watched threads (${bot.watchedThreadIds.length}): ${bot.watchedThreadIds.length > 0 ? bot.watchedThreadIds.join(", ") : "none"}
- Ignored threads (${bot.ignoredThreadIds.length}): ${bot.ignoredThreadIds.length > 0 ? bot.ignoredThreadIds.join(", ") : "none"}
- Pins (${pins.length}/${BOT_PINS_LIMIT}): ${pinsSummary}`,
  ];

  if (bot.triageQueueEnabled === true) {
    sections.push(`### Triage queue

When a thread event wakes you, the user sees your reply one topic at a time, highest priority first; the rest wait in an "Up next" queue. Start each topic in a reply with its own marker on its own line, so a digest with several topics gets one marker per topic:

\`<!-- t3:item priority="high" title="Short action title" -->\`

- \`high\`: needs the user's decision or blocks work.
- \`medium\`: something to act on, review, or try.
- \`low\`: an FYI or status update.

The title is optional; keep it under 80 characters and name the action, not the news. The marker is invisible to the user. A reply without markers becomes one medium item. Replies to the user's own messages are not queued.`);
  }

  const custom = bot.instructions.trim();
  if (custom.length > 0) {
    sections.push(`### Domain instructions\n\n${custom}`);
  }

  return `<t3_bot_instructions>\n${sections.join("\n\n")}\n</t3_bot_instructions>`;
}
