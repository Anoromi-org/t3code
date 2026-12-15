import "~/index.css";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotPin,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  shells: new Map<
    string,
    { readonly title: string; readonly bot?: OrchestrationV2ThreadBotConfig }
  >(),
  canUpdatePins: true,
  commandCalls: [] as Array<unknown>,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canUpdatePins,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/entities"), () => ({
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.shells.get(`${ref.environmentId}:${ref.threadId}`) ?? null) : null) as never,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => async (input: unknown) => {
    state.commandCalls.push(input);
    return AsyncResult.success(undefined);
  }) as never,
}));

import { render } from "../../../test/render";
import { AnchoredToastProvider, ToastProvider } from "../ui/toast";
import { clearBotPinJump, useBotPinJumpStore } from "./botPinJumpStore";
import { ThreadDetailsBotPins } from "./ThreadDetailsBotPins";

const environmentId = EnvironmentId.make("environment:pins-test");
const botThreadId = ThreadId.make("thread:bot-pins-ui");

function setup(pins?: ReadonlyArray<OrchestrationV2BotPin>, isBot = true) {
  state.shells.clear();
  state.canUpdatePins = true;
  state.commandCalls.length = 0;
  clearBotPinJump();
  state.shells.set(`${environmentId}:${botThreadId}`, {
    title: "Release Bot",
    ...(isBot
      ? {
          bot: {
            instructions: "Manage releases.",
            subscription: { kind: "none" },
            watchedThreadIds: [],
            ignoredThreadIds: [],
            ...(pins === undefined ? {} : { pins }),
          },
        }
      : {}),
  });
}

it("renders nothing for non-bot threads and bot threads with no pins", async () => {
  setup(undefined, false);
  await using nonBot = await render(
    <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />,
  );
  expect(nonBot.container.innerHTML).toBe("");

  setup([], true);
  await using emptyBot = await render(
    <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />,
  );
  expect(emptyBot.container.innerHTML).toBe("");
});

it("jumps to thread points for anchored and legacy pins, marks stale, and supports Done with Undo", async () => {
  const nowMs = Date.parse("2026-12-14T12:00:00.000Z");
  using _now = vi.spyOn(Date, "now").mockReturnValue(nowMs);

  const recentCreatedAt = DateTime.makeUnsafe("2026-12-14T10:00:00.000Z");
  const staleCreatedAt = DateTime.makeUnsafe("2026-12-09T12:00:00.000Z");
  const run1 = RunId.make("run:bot-turn-1");
  const msg2 = MessageId.make("msg:bot-turn-2");
  setup([
    {
      id: "p1",
      title: "Review preview deploy",
      detail: "Check right panel density before shipping",
      runId: run1,
      createdAt: recentCreatedAt,
    },
    {
      id: "p2",
      title: "Inspect migration checklist",
      messageId: msg2,
      createdAt: staleCreatedAt,
    },
    {
      id: "p3",
      title: "Legacy pin without anchor",
      createdAt: recentCreatedAt,
    },
  ]);

  await using screen = await render(
    <ToastProvider position="bottom-right">
      <AnchoredToastProvider>
        <div className="w-72">
          <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />
        </div>
      </AnchoredToastProvider>
    </ToastProvider>,
  );

  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("3");
  const list = screen.container.querySelector("[data-thread-details-pins-list]");
  expect(list).not.toBeNull();

  const staleAge = screen.container.querySelector('[data-bot-pin-id="p2"] [data-pin-stale]');
  expect(staleAge?.textContent).toBe("5d");
  expect(screen.container.querySelector('[data-bot-pin-id="p1"] [data-pin-stale]')).toBeNull();

  // Clicking run-anchored pin dispatches a jump request for that run.
  await userEvent.click(screen.getByRole("button", { name: /^Review preview deploy/ }));
  expect(useBotPinJumpStore.getState().request).toMatchObject({
    threadKey: `${environmentId}:${botThreadId}`,
    pinId: "p1",
    runId: run1,
    createdAtMs: DateTime.toEpochMillis(recentCreatedAt),
  });

  // Clicking message-anchored pin dispatches a jump request for that message.
  await userEvent.click(screen.getByRole("button", { name: /^Inspect migration checklist/ }));
  expect(useBotPinJumpStore.getState().request).toMatchObject({
    threadKey: `${environmentId}:${botThreadId}`,
    pinId: "p2",
    messageId: msg2,
    createdAtMs: DateTime.toEpochMillis(staleCreatedAt),
  });

  // Legacy pin without runId/messageId is also a clickable button and dispatches a timestamp jump.
  await userEvent.click(screen.getByRole("button", { name: /^Legacy pin without anchor/ }));
  expect(useBotPinJumpStore.getState().request).toMatchObject({
    threadKey: `${environmentId}:${botThreadId}`,
    pinId: "p3",
    createdAtMs: DateTime.toEpochMillis(recentCreatedAt),
  });
  expect(useBotPinJumpStore.getState().request?.runId).toBeUndefined();
  expect(useBotPinJumpStore.getState().request?.messageId).toBeUndefined();

  // Hover row and click Done to unpin, then click Undo toast to restore with original anchor/createdAt.
  await userEvent.hover(screen.getByRole("button", { name: /^Review preview deploy/ }));
  await userEvent.click(screen.getByRole("button", { name: 'Mark "Review preview deploy" done' }));
  expect(state.commandCalls).toEqual([
    {
      environmentId,
      input: {
        threadId: botThreadId,
        action: "unpin",
        id: "p1",
      },
    },
  ]);

  const undoButton = page.getByRole("button", { name: "Undo" });
  await expect.element(undoButton).toBeVisible();
  await userEvent.click(undoButton);
  expect(state.commandCalls[1]).toEqual({
    environmentId,
    input: {
      threadId: botThreadId,
      action: "pin",
      id: "p1",
      title: "Review preview deploy",
      detail: "Check right panel density before shipping",
      runId: run1,
      pinCreatedAt: recentCreatedAt,
    },
  });
});
