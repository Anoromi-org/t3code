import { mSource, msg, part, plural } from "gt-react";
import { MessageCircleQuestionIcon, ShieldQuestionIcon } from "lucide-react";

import type { MessageResolver } from "~/i18n/messages";
import type { BlockedWatchedThread } from "~/lib/botWatchers";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function buildAskBotWatchedPendingPrompt(
  blocked: ReadonlyArray<BlockedWatchedThread>,
): string {
  if (blocked.length === 1) {
    const target = blocked[0]!;
    if (target.requestKind === "user_input") {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt sent to the bot stays English per docs/internals/14_i18n.md
      return `Check blocked watched thread "${target.title}" (threadId: ${target.threadId}), which is awaiting user input (requestId: ${target.requestId}). Read it with t3_pending_request and either answer it or call t3_bot_ask_user.`;
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt sent to the bot stays English per docs/internals/14_i18n.md
    return `Check blocked watched thread "${target.title}" (threadId: ${target.threadId}), which is waiting for approval (requestId: ${target.requestId}), and call t3_bot_ask_user to summarize what needs approval.`;
  }
  const summary = blocked
    .map(
      (entry) =>
        `"${entry.title}" (threadId: ${entry.threadId}, ${entry.requestKind === "user_input" ? "user input" : "approval"}, requestId: ${entry.requestId})`,
    )
    .join("; ");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt sent to the bot stays English per docs/internals/14_i18n.md
  return `Check these blocked watched threads and either answer them with t3_pending_request or call t3_bot_ask_user: ${summary}.`;
}

export function botWatchedPendingRequestsBannerItem(
  input: {
    readonly blocked: ReadonlyArray<BlockedWatchedThread>;
    readonly canOperate: boolean;
    readonly onOpenThread: (entry: BlockedWatchedThread) => void;
    readonly onAskBot: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  const { blocked, canOperate, onOpenThread, onAskBot } = input;
  if (blocked.length === 0) return null;

  const hasApproval = blocked.some((entry) => entry.requestKind === "approval");
  const allApproval = blocked.every((entry) => entry.requestKind === "approval");
  const allInput = blocked.every((entry) => entry.requestKind === "user_input");
  const icon = hasApproval ? (
    <ShieldQuestionIcon className="text-warning" />
  ) : (
    <MessageCircleQuestionIcon className="text-warning" />
  );

  if (blocked.length === 1) {
    const first = blocked[0]!;
    return {
      id: "bot-watched-pending-requests",
      variant: "warning",
      group: "attention",
      icon,
      title:
        first.requestKind === "approval"
          ? resolve(msg("Watched thread needs approval"))
          : resolve(msg("Watched thread needs input")),
      description: first.title,
      actions: (
        <div className="flex items-center gap-1">
          <Button type="button" size="xs" variant="ghost" onClick={() => onOpenThread(first)}>
            {resolve(msg("Open thread"))}
          </Button>
          {canOperate ? (
            <Button type="button" size="xs" variant="ghost" onClick={onAskBot}>
              {resolve(msg("Ask bot"))}
            </Button>
          ) : null}
        </div>
      ),
    };
  }

  const count = blocked.length;
  const title = allApproval
    ? resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} watched thread needs approval`,
            other: part`${{ count }} watched threads need approval`,
          },
        )}`,
      )
    : allInput
      ? resolve(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} watched thread needs input`,
              other: part`${{ count }} watched threads need input`,
            },
          )}`,
        )
      : resolve(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} watched thread needs attention`,
              other: part`${{ count }} watched threads need attention`,
            },
          )}`,
        );

  return {
    id: "bot-watched-pending-requests",
    variant: "warning",
    group: "attention",
    icon,
    title,
    ...(canOperate
      ? {
          actions: (
            <Button type="button" size="xs" variant="ghost" onClick={onAskBot}>
              {resolve(msg("Ask bot"))}
            </Button>
          ),
        }
      : {}),
    children: blocked.map((entry) => (
      <ComposerBanner.Row key={`${entry.environmentId}:${entry.threadId}`}>
        <ComposerBanner.Icon>
          {entry.requestKind === "approval" ? (
            <ShieldQuestionIcon className="text-warning" />
          ) : (
            <MessageCircleQuestionIcon className="text-warning" />
          )}
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <span className="min-w-0 truncate text-foreground">{entry.title}</span>
          <ComposerBanner.Separator />
          <span className="shrink-0 text-muted-foreground">
            {entry.requestKind === "approval"
              ? resolve(msg({ context: "pending request type" })`Approval`)
              : resolve(msg({ context: "pending request type" })`Input needed`)}
          </span>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <Button type="button" size="xs" variant="ghost" onClick={() => onOpenThread(entry)}>
            {resolve(msg("Open thread"))}
          </Button>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    )),
  };
}
