import "~/index.css";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2BotPin,
  OrchestrationV2ThreadBotConfig,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

interface MockUpdateBotPinsCall {
  readonly environmentId: EnvironmentId;
  readonly input:
    | {
        readonly threadId: ThreadId;
        readonly action: "unpin";
        readonly id: string;
      }
    | {
        readonly threadId: ThreadId;
        readonly action: "pin";
        readonly id: string;
        readonly title: string;
        readonly detail?: string;
        readonly runId?: RunId;
        readonly messageId?: MessageId;
        readonly pinCreatedAt?: DateTime.Utc;
      };
}

const state = vi.hoisted(() => ({
  shells: new Map<
    string,
    { readonly title: string; readonly bot?: OrchestrationV2ThreadBotConfig }
  >(),
  listeners: new Set<() => void>(),
  canUpdatePins: true,
  commandCalls: [] as Array<MockUpdateBotPinsCall>,
}));

function notifyShellsChanged() {
  for (const listener of state.listeners) listener();
}

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canUpdatePins,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/entities"), () => ({
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    useSyncExternalStore(
      (onChange) => {
        state.listeners.add(onChange);
        return () => state.listeners.delete(onChange);
      },
      () => (ref ? (state.shells.get(`${ref.environmentId}:${ref.threadId}`) ?? null) : null),
    )) as never,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- pre-existing fork bot browser test preserved across rebase
vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => async (call: MockUpdateBotPinsCall) => {
    state.commandCalls.push(call);
    const key = `${call.environmentId}:${call.input.threadId}`;
    const existing = state.shells.get(key);
    if (existing?.bot) {
      const currentPins = existing.bot.pins ?? [];
      const nextPins =
        call.input.action === "unpin"
          ? currentPins.filter((pin) => pin.id !== call.input.id)
          : [
              ...currentPins.filter((pin) => pin.id !== call.input.id),
              {
                id: call.input.id,
                title: call.input.title,
                ...(call.input.detail === undefined ? {} : { detail: call.input.detail }),
                ...(call.input.runId === undefined ? {} : { runId: call.input.runId }),
                ...(call.input.messageId === undefined ? {} : { messageId: call.input.messageId }),
                createdAt: call.input.pinCreatedAt ?? DateTime.makeUnsafe(Date.now()),
              },
            ];
      state.shells.set(key, {
        ...existing,
        bot: {
          ...existing.bot,
          pins: nextPins,
        },
      });
      notifyShellsChanged();
    }
    return AsyncResult.success(undefined);
  }) as never,
}));

import { render } from "../../../test/render";
import { AnchoredToastProvider, ToastProvider } from "../ui/toast";
import { clearBotPinJump, useBotPinJumpStore } from "./botPinJumpStore";
import { clearRemovedBotPins, ThreadDetailsBotPins } from "./ThreadDetailsBotPins";
import { useSyncExternalStore } from "react";

const environmentId = EnvironmentId.make("environment:pins-test");
const botThreadId = ThreadId.make("thread:bot-pins-ui");

function setup(pins?: ReadonlyArray<OrchestrationV2BotPin>, isBot = true) {
  state.shells.clear();
  state.canUpdatePins = true;
  state.commandCalls.length = 0;
  clearBotPinJump();
  clearRemovedBotPins();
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

it("jumps to thread points for anchored and legacy pins, marks stale, and supports unobstructed Done with inline Undo", async () => {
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
    <ToastProvider position="top-right">
      <AnchoredToastProvider>
        <div className="fixed top-2 right-2 w-72">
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

  // Removing a pin does not pop a covering toast and leaves the next pin immediately clickable.
  await userEvent.hover(screen.getByRole("button", { name: /^Review preview deploy/ }));
  await userEvent.click(screen.getByRole("button", { name: 'Mark "Review preview deploy" done' }));
  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("2");
  expect(document.querySelector('[data-slot="toast-title"]')).toBeNull();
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

  // Immediately remove the next pin in rapid succession without obstruction.
  await userEvent.hover(screen.getByRole("button", { name: /^Inspect migration checklist/ }));
  await userEvent.click(
    screen.getByRole("button", { name: 'Mark "Inspect migration checklist" done' }),
  );
  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("1");
  expect(document.querySelector('[data-slot="toast-title"]')).toBeNull();

  // Clicking the inline Undo restores pins in LIFO order with original anchor/createdAt.
  const undoButton = screen.getByRole("button", { name: "Undo" });
  await expect.element(undoButton).toBeVisible();
  await userEvent.click(undoButton);
  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("2");
  expect(state.commandCalls[2]).toEqual({
    environmentId,
    input: {
      threadId: botThreadId,
      action: "pin",
      id: "p2",
      title: "Inspect migration checklist",
      messageId: msg2,
      pinCreatedAt: staleCreatedAt,
    },
  });

  await userEvent.click(undoButton);
  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("3");
  expect(state.commandCalls[3]).toEqual({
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
  await expect.element(screen.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it("keeps an inline Undo row when removing the last pin and restores it", async () => {
  const createdAt = DateTime.makeUnsafe("2026-12-14T10:00:00.000Z");
  const run1 = RunId.make("run:bot-turn-last");
  setup([
    {
      id: "p-last",
      title: "Final release check",
      runId: run1,
      createdAt,
    },
  ]);

  await using screen = await render(
    <ToastProvider position="top-right">
      <AnchoredToastProvider>
        <div className="fixed top-2 right-2 w-72">
          <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />
        </div>
      </AnchoredToastProvider>
    </ToastProvider>,
  );

  await userEvent.hover(screen.getByRole("button", { name: /^Final release check/ }));
  await userEvent.click(screen.getByRole("button", { name: 'Mark "Final release check" done' }));

  expect(document.querySelector('[data-slot="toast-title"]')).toBeNull();
  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("0");
  await expect.element(screen.getByTestId("thread-details-bot-pins-empty-undo")).toBeVisible();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Pin removed");

  const undoButton = screen.getByRole("button", { name: "Undo" });
  await expect.element(undoButton).toBeVisible();
  await userEvent.click(undoButton);

  await expect.element(screen.getByTestId("thread-details-bot-pins-count")).toHaveTextContent("1");
  await expect
    .element(screen.getByTestId("thread-details-bot-pins-empty-undo"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Final release check/ })).toBeVisible();
  expect(state.commandCalls[1]).toEqual({
    environmentId,
    input: {
      threadId: botThreadId,
      action: "pin",
      id: "p-last",
      title: "Final release check",
      runId: run1,
      pinCreatedAt: createdAt,
    },
  });
});

it("preserves inline Undo across popover close and reopen within the undo window", async () => {
  const createdAt = DateTime.makeUnsafe("2026-12-14T10:00:00.000Z");
  setup([
    {
      id: "p-popover",
      title: "Check popover dismissal",
      createdAt,
    },
  ]);

  await using firstPopover = await render(
    <ToastProvider position="top-right">
      <AnchoredToastProvider>
        <div className="fixed top-2 right-2 w-72">
          <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />
        </div>
      </AnchoredToastProvider>
    </ToastProvider>,
  );

  await userEvent.hover(firstPopover.getByRole("button", { name: /^Check popover dismissal/ }));
  await userEvent.click(
    firstPopover.getByRole("button", { name: 'Mark "Check popover dismissal" done' }),
  );
  await expect
    .element(firstPopover.getByTestId("thread-details-bot-pins-empty-undo"))
    .toBeVisible();

  // Simulate closing the transient Thread Details popover and reopening it before expiry.
  await firstPopover.unmount();

  await using reopenedPopover = await render(
    <ToastProvider position="top-right">
      <AnchoredToastProvider>
        <div className="fixed top-2 right-2 w-72">
          <ThreadDetailsBotPins environmentId={environmentId} threadId={botThreadId} />
        </div>
      </AnchoredToastProvider>
    </ToastProvider>,
  );

  await expect
    .element(reopenedPopover.getByTestId("thread-details-bot-pins-empty-undo"))
    .toBeVisible();
  await userEvent.click(reopenedPopover.getByRole("button", { name: "Undo" }));
  await expect
    .element(reopenedPopover.getByTestId("thread-details-bot-pins-count"))
    .toHaveTextContent("1");
  await expect
    .element(reopenedPopover.getByRole("button", { name: /^Check popover dismissal/ }))
    .toBeVisible();
});
