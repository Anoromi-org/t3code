import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  currentFixedTimeSlot,
  isSameSchedule,
  nextScheduledRunAt,
  resolveDueFixedTimeSlot,
} from "./Schedule.ts";

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it("does not lose a Saturday run when a clock change skips the starting wall hour", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [6] },
      // Friday at 23:30. The following Saturday has no 23:30 because the clock jumps to Sunday.
      DateTime.makeZonedUnsafe("2026-03-28T01:30:00.000Z", { timeZone: "America/Nuuk" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-03-28T11:00:00.000Z");
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", catchUp: false },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", catchUp: false },
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
      ),
    ).toBe(false);
  });

  it("resolves same-day catch-up slots without firing non-matching weekdays or yesterday's slot", () => {
    const la = (day: number, hour: number, minute = 0) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 7, day, hour, minute, second: 0, millisecond: 0 },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      );

    // Without catchUp (omitted or false), booting >10 minutes late skips the slot.
    expect(
      resolveDueFixedTimeSlot(
        { type: "fixed_time", timeOfDay: "09:00" },
        la(3, 9, 0),
        la(3, 9, 11),
      ),
    ).toBeNull();
    expect(
      resolveDueFixedTimeSlot(
        { type: "fixed_time", timeOfDay: "09:00", catchUp: false },
        la(3, 9, 0),
        la(3, 11, 30),
      ),
    ).toBeNull();

    // With catchUp: true, booting hours late on the same matching day returns today's slot.
    const sameDay = resolveDueFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
      la(3, 9, 0),
      la(3, 11, 30),
    );
    expect(sameDay ? DateTime.formatIso(sameDay) : null).toBe(DateTime.formatIso(la(3, 9, 0)));

    // Multi-day outage coalesces to today's single slot.
    const multiDay = resolveDueFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
      la(1, 9, 0),
      la(5, 14, 0),
    );
    expect(multiDay ? DateTime.formatIso(multiDay) : null).toBe(DateTime.formatIso(la(5, 9, 0)));

    // Booting before today's timeOfDay does NOT fire yesterday's missed slot.
    expect(
      resolveDueFixedTimeSlot(
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
        la(2, 9, 0),
        la(3, 7, 30),
      ),
    ).toBeNull();

    // Weekday-restricted job missed Friday (July 3) and booted Saturday (July 4) skips.
    expect(
      resolveDueFixedTimeSlot(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5], catchUp: true },
        la(3, 9, 0),
        la(4, 11, 0),
      ),
    ).toBeNull();

    // Does not fire a slot strictly earlier than dueAt (e.g. host time zone shifted east).
    expect(
      resolveDueFixedTimeSlot(
        { type: "fixed_time", timeOfDay: "09:00", catchUp: true },
        la(3, 12, 0),
        la(3, 13, 0),
      ),
    ).toBeNull();

    // Midnight rollover inside the 10-minute grace window still catches Friday's 23:55 on Saturday 00:05.
    const midnightGrace = resolveDueFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "23:55", weekdays: [1, 2, 3, 4, 5], catchUp: true },
      la(2, 23, 55),
      la(4, 0, 5),
    );
    expect(midnightGrace ? DateTime.formatIso(midnightGrace) : null).toBe(
      DateTime.formatIso(la(3, 23, 55)),
    );

    // DST fall-back and spring-forward resolve today's catch-up slot to the same instant as nextScheduledRunAt.
    const fallBackSlot = currentFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0], catchUp: true },
      DateTime.makeZonedUnsafe("2026-11-01T15:00:00.000Z", { timeZone: "America/New_York" }),
    );
    expect(fallBackSlot ? DateTime.formatIso(fallBackSlot) : null).toBe("2026-11-01T05:30:00.000Z");

    const springForwardSlot = currentFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "02:30", weekdays: [0], catchUp: true },
      DateTime.makeZonedUnsafe("2026-03-08T14:00:00.000Z", { timeZone: "America/New_York" }),
    );
    expect(springForwardSlot ? DateTime.formatIso(springForwardSlot) : null).toBe(
      "2026-03-08T07:30:00.000Z",
    );
  });
});
