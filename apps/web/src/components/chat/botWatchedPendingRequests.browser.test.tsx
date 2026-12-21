import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { useMessages } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { collectBlockedWatchedThreads, type BlockedWatchedThread } from "../../lib/botWatchers";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import {
  botWatchedPendingRequestsBannerItem,
  buildAskBotWatchedPendingPrompt,
} from "./botWatchedPendingRequests";

const ENV_ID = EnvironmentId.make("env-local");
const NOW = DateTime.makeUnsafe("2026-12-21T08:00:00.000Z");

function makeWatchedShell(input: {
  readonly id: string;
  readonly title: string;
  readonly requestKind: "user_input" | "command" | "auth_refresh" | null;
}) {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(input.id),
    title: input.title,
    archivedAt: null,
    source: {
      pendingRuntimeRequest:
        input.requestKind === null
          ? null
          : {
              id: RuntimeRequestId.make(`req-${input.id}`),
              kind: input.requestKind,
              createdAt: NOW,
            },
    },
  };
}

function Harness(props: {
  readonly isBotRunning: boolean;
  readonly watchedShells: ReadonlyArray<ReturnType<typeof makeWatchedShell>>;
  readonly onOpenThread: (entry: BlockedWatchedThread) => void;
  readonly onAskBot: (prompt: string) => void;
}) {
  const messages = useMessages();
  const bot = {
    instructions: "Coordinate tasks.",
    subscription: { kind: "none" as const },
    watchedThreadIds: props.watchedShells.map((shell) => shell.id),
    ignoredThreadIds: [],
  };
  const blocked = props.isBotRunning
    ? []
    : collectBlockedWatchedThreads({ environmentId: ENV_ID, bot }, props.watchedShells);
  const item = botWatchedPendingRequestsBannerItem(
    {
      blocked,
      canOperate: true,
      onOpenThread: props.onOpenThread,
      onAskBot: () => props.onAskBot(buildAskBotWatchedPendingPrompt(blocked)),
    },
    messages,
  );
  return <ComposerBannerStack items={item === null ? [] : [item]} detached />;
}

it("shows watched-thread pending-request banner when bot is idle, fires actions, and clears on resolution", async () => {
  const onOpenThread = vi.fn();
  const onAskBot = vi.fn();
  const blockedInput = makeWatchedShell({
    id: "thread-1",
    title: "Migrate auth tokens",
    requestKind: "user_input",
  });
  const authOnly = makeWatchedShell({
    id: "thread-auth",
    title: "Auth refresh thread",
    requestKind: "auth_refresh",
  });

  await using screen = await render(
    <Harness
      isBotRunning={false}
      watchedShells={[blockedInput, authOnly]}
      onOpenThread={onOpenThread}
      onAskBot={onAskBot}
    />,
    // Pure banner test needs no router.
    { router: false },
  );

  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("Watched thread needs input")).toBeVisible();
  await expect.element(screen.getByText("Migrate auth tokens")).toBeVisible();
  const singleBanner = screen.getByRole("alert").element();
  expect(singleBanner.textContent).not.toContain("Auth refresh thread");
  expect(singleBanner.scrollWidth).toBeLessThanOrEqual(singleBanner.clientWidth + 1);

  await screen.getByRole("button", { name: "Open thread" }).click();
  expect(onOpenThread).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: ENV_ID,
      threadId: ThreadId.make("thread-1"),
      requestKind: "user_input",
    }),
  );

  await screen.getByRole("button", { name: "Ask bot" }).click();
  expect(onAskBot).toHaveBeenCalledWith(expect.stringContaining("Migrate auth tokens"));
  expect(onAskBot).toHaveBeenCalledWith(expect.stringContaining("t3_pending_request"));

  // Hides while bot is actively running.
  await screen.rerender(
    <Harness
      isBotRunning={true}
      watchedShells={[blockedInput]}
      onOpenThread={onOpenThread}
      onAskBot={onAskBot}
    />,
  );
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  // Lists multiple blocked threads cleanly when both input and approval are stalled.
  const blockedApproval = makeWatchedShell({
    id: "thread-2",
    title: "Deploy release",
    requestKind: "command",
  });
  await screen.rerender(
    <Harness
      isBotRunning={false}
      watchedShells={[blockedInput, blockedApproval]}
      onOpenThread={onOpenThread}
      onAskBot={onAskBot}
    />,
  );
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("2 watched threads need attention")).toBeVisible();
  await expect.element(screen.getByText("Deploy release")).toBeVisible();
  await expect.element(screen.getByText("Approval")).toBeVisible();

  // Disappears immediately once all watched requests are resolved.
  await screen.rerender(
    <Harness
      isBotRunning={false}
      watchedShells={[
        makeWatchedShell({ id: "thread-1", title: "Migrate auth tokens", requestKind: null }),
        makeWatchedShell({ id: "thread-2", title: "Deploy release", requestKind: null }),
      ]}
      onOpenThread={onOpenThread}
      onAskBot={onAskBot}
    />,
  );
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
