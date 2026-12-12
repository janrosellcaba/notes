import { describe, expect, it } from "vitest";

import type { CalendarEvent } from "./calendar";
import { eventDays } from "./calendar";
import { layoutDay } from "./timeGrid";

function ev(title: string, start: string, end: string, allDay = false): CalendarEvent {
  return { id: title, title, start, end, all_day: allDay, location: null, url: null, calendar: "c", color: "#4a90e2", account: "a" };
}

function summary(day: string, events: CalendarEvent[]) {
  return layoutDay(events, day).map((p) => [p.event.title, p.startMin, p.endMin, p.column, p.columns]);
}

describe("layoutDay", () => {
  it("puts overlapping events side by side and frees the width after", () => {
    const monday = [
      ev("dot", "2026-12-14T09:00:00+01:00", "2026-12-14T18:00:00+01:00"),
      ev("call", "2026-12-14T16:00:00+01:00", "2026-12-14T17:00:00+01:00"),
      ev("lab", "2026-12-14T18:00:00+01:00", "2026-12-14T20:00:00+01:00"),
    ];
    expect(summary("2026-12-14", monday)).toEqual([
      ["dot", 540, 1080, 0, 2],
      ["call", 960, 1020, 1, 2],
      ["lab", 1080, 1200, 0, 1],
    ]);
  });

  it("reuses a column once it is free", () => {
    const tuesday = [
      ev("dot", "2026-12-15T09:00:00+01:00", "2026-12-15T18:00:00+01:00"),
      ev("a", "2026-12-15T09:00:00+01:00", "2026-12-15T10:15:00+01:00"),
      ev("b", "2026-12-15T11:00:00+01:00", "2026-12-15T12:15:00+01:00"),
    ];
    expect(summary("2026-12-15", tuesday).map((row) => row[3])).toEqual([0, 1, 1]);
  });

  it("clips events that cross midnight and drops the empty tail", () => {
    const events = [
      ev("dinner", "2026-12-17T20:30:00+01:00", "2026-12-18T00:00:00+01:00"),
      ev("late", "2026-12-17T23:00:00+01:00", "2026-12-18T02:00:00+01:00"),
    ];
    expect(summary("2026-12-18", events)).toEqual([["late", 0, 120, 0, 1]]);
    const late = layoutDay(events, "2026-12-17").find((p) => p.event.title === "late");
    expect(late?.continuesAfter).toBe(true);
  });

  it("ignores all-day events", () => {
    expect(layoutDay([ev("holiday", "2026-12-25", "2026-12-26", true)], "2026-12-25")).toEqual([]);
  });
});

describe("eventDays", () => {
  it("spans all-day events with an exclusive end", () => {
    expect(eventDays(ev("bridge", "2026-12-07", "2026-12-09", true))).toEqual(["2026-12-07", "2026-12-08"]);
  });

  it("does not spill a timed event that ends at midnight into the next day", () => {
    expect(eventDays(ev("dinner", "2026-12-17T20:30:00+01:00", "2026-12-18T00:00:00+01:00"))).toEqual(["2026-12-17"]);
  });
});
