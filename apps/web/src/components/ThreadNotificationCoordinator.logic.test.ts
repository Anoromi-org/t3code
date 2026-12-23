import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  RELEASED_COMPLETION_GRACE_MS,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";

const working: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};
const completed = (at: number): ThreadNotificationObservation => ({
  attention: null,
  requestId: null,
  settled: true,
  completedAt: at,
  backgroundWake: false,
});
const waking: ThreadNotificationObservation = { ...working, backgroundWake: true };
const woke = (at: number): ThreadNotificationObservation => ({
  ...completed(at),
  backgroundWake: true,
});
const visible = { archived: false, quiet: false, snoozed: false };
const snoozed = { ...visible, snoozed: true };

function fakeTimers(): Disposable {
  vi.useFakeTimers();
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

function harness() {
  const notify = vi.fn();
  const gate = createThreadNotificationGate<string>(notify);
  let prior: ThreadNotificationObservation | undefined;
  const observe = (
    next: ThreadNotificationObservation,
    options: Parameters<typeof gate.observe>[3] = visible,
  ) => {
    gate.observe("thread", prior, next, options);
    prior = next;
  };
  return { gate, notify, observe };
}

describe("createThreadNotificationGate", () => {
  it("skips a completion seen while snoozed, but still notifies attention", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1), snoozed);
    observe({ ...completed(1) });
    expect(notify).not.toHaveBeenCalled();
    observe({ ...working, attention: "run-2:approval" }, snoozed);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
  });

  it("notifies a completion immediately and only once", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
    observe({ ...completed(1) });
    observe(working);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("notifies each newer completion immediately", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    observe(working);
    observe(completed(2));
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("notifies each attention once per stretch and still notifies the subsequent completion", () => {
    const { notify, observe } = harness();
    observe(working);
    const attention = { ...working, attention: "run-1:approval:a", requestId: "a" };
    observe(attention);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
    observe({ ...attention });
    expect(notify).toHaveBeenCalledTimes(1);
    observe({ ...attention, attention: "run-1:approval:b", requestId: "b" });
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(2);
    observe(working);
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(3);
    const subagent = { ...attention, attention: "run-1:approval:", requestId: null };
    observe(subagent);
    observe(attention);
    observe(subagent);
    expect(notify).toHaveBeenCalledTimes(5);
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "completion"],
    ]);
  });

  it("never notifies existing, archived or stopped completions, including when unarchived", () => {
    const { notify, observe } = harness();
    observe(completed(1));
    observe(working);
    observe(completed(2), { ...visible, quiet: true });
    observe(completed(2));
    observe(working);
    observe(completed(3), { ...visible, archived: true });
    observe(completed(3));
    expect(notify).not.toHaveBeenCalled();
    observe(working);
    observe(completed(4));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
  });

  it("waits out the grace before notifying a wake's completion, and a final wake replaces it", () => {
    using _timers = fakeTimers();
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    // Held until the monitor left, or completing after it already had: either way unheld here.
    observe(waking);
    observe(woke(2));
    expect(notify).toHaveBeenCalledTimes(1);
    observe(working);
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    observe(completed(3));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
  });

  it("suppresses both attention and completion notifications while muted by a bot", () => {
    const { notify, observe } = harness();
    const muted = { ...visible, muted: true };
    observe(working, muted);
    observe({ ...working, attention: "run-1:user_input:req-1", requestId: "req-1" }, muted);
    observe(completed(1), muted);
    expect(notify).not.toHaveBeenCalled();

    // Unmuting resumes normal notifications for subsequent attention and completions.
    observe({ ...working, attention: "run-2:approval:req-2", requestId: "req-2" }, visible);
    observe(completed(2), visible);
    expect(notify.mock.calls).toEqual([
      ["thread", "input"],
      ["thread", "completion"],
    ]);
  });

  it("keeps routine unhighlighted bot completions silent and notifies once per unseen bot highlight", () => {
    const { notify, observe } = harness();
    const botWorking: ThreadNotificationObservation = {
      ...working,
      isBot: true,
      openHighlightIds: [],
    };
    // Initial snapshot with an existing highlight must not notify on connect/reconnect.
    observe({
      ...completed(1),
      isBot: true,
      openHighlightIds: ["msg-0#0"],
    });
    expect(notify).not.toHaveBeenCalled();

    // Routine unhighlighted bot wake completion stays silent.
    observe({ ...botWorking, backgroundWake: true, openHighlightIds: ["msg-0#0"] });
    observe({
      ...woke(2),
      isBot: true,
      openHighlightIds: ["msg-0#0"],
    });
    expect(notify).not.toHaveBeenCalled();

    // New highlight triggers exactly one "highlight" notification even across repeated snapshots.
    observe({
      ...woke(3),
      isBot: true,
      openHighlightIds: ["msg-0#0", "msg-3#0"],
    });
    observe({
      ...woke(3),
      isBot: true,
      openHighlightIds: ["msg-0#0", "msg-3#0"],
    });
    expect(notify.mock.calls).toEqual([["thread", "highlight"]]);

    // Clearing a highlight does not trigger a notification.
    observe({
      ...woke(3),
      isBot: true,
      openHighlightIds: ["msg-0#0"],
    });
    expect(notify).toHaveBeenCalledTimes(1);

    // Muted or archived bot threads suppress highlight notifications.
    observe(
      { ...woke(4), isBot: true, openHighlightIds: ["msg-0#0", "msg-4#0"] },
      { ...visible, muted: true },
    );
    observe(
      { ...woke(5), isBot: true, openHighlightIds: ["msg-0#0", "msg-4#0", "msg-5#0"] },
      { ...visible, archived: true },
    );
    expect(notify).toHaveBeenCalledTimes(1);

    // Another visible new highlight notifies again.
    observe({
      ...woke(6),
      isBot: true,
      openHighlightIds: ["msg-0#0", "msg-6#0"],
    });
    expect(notify.mock.calls).toEqual([
      ["thread", "highlight"],
      ["thread", "highlight"],
    ]);
  });
});

describe("isSnoozedForNotification", () => {
  const snoozedAt = Date.parse("2026-01-01T11:00:00.000Z");
  const wakeAt = Date.parse("2026-01-01T12:00:00.000Z");
  const thread = {
    snoozedAt: new Date(snoozedAt).toISOString(),
    snoozedUntil: new Date(wakeAt).toISOString(),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  const later = wakeAt + 60_000;

  it.each([
    ["during the snooze, processed after the wake", thread, wakeAt - 1, later, true],
    ["before the snooze, processed after the wake", thread, snoozedAt - 1, later, false],
  ])("a completion %s is suppressed: %s", (_name, shell, completedAt, now, expected) => {
    expect(isSnoozedForNotification(shell, completedAt, now)).toBe(expected);
  });
});
