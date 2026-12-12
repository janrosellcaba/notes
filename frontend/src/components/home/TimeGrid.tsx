import { useEffect, useRef, useState } from "react";

import type { CalendarEvent } from "../../lib/calendar";
import { contrastInk } from "../../lib/color";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { HOUR_PX, dayStart, formatMinutes, layoutDay } from "../../lib/timeGrid";

export type GridTask = { id: string; title: string; done: boolean };

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const ALL_DAY_ROWS = 3;
const DEFAULT_SCROLL_HOUR = 7;

function minutesNow(day: string, now: number): number | null {
  const from = dayStart(day);
  const minutes = (now - from) / 60_000;
  return minutes >= 0 && minutes < 24 * 60 ? minutes : null;
}

/**
 * Week or day view in the style of Google Calendar: an all-day lane on top
 * (all-day events and tasks due that day), then 24 hour rows with timed events.
 */
export function TimeGrid({
  days,
  today,
  eventsByDay,
  tasksByDay,
  language,
  onOpenDay,
  onDropTask,
}: {
  days: string[];
  today: string;
  eventsByDay: Map<string, CalendarEvent[]>;
  tasksByDay: Map<string, GridTask[]>;
  language: string;
  onOpenDay: (day: string) => void;
  onDropTask: (day: string, taskId: string) => void;
}) {
  const { t } = useI18n();
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [dragOver, setDragOver] = useState<string | null>(null);
  const columns = `3.25rem repeat(${days.length}, minmax(0, 1fr))`;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Open on the working day: 07:00, or earlier if something starts before.
  const firstDay = days[0];
  useEffect(() => {
    let earliest = DEFAULT_SCROLL_HOUR * 60;
    for (const day of days) {
      for (const placed of layoutDay(eventsByDay.get(day) ?? [], day)) earliest = Math.min(earliest, placed.startMin);
    }
    if (scroller.current) scroller.current.scrollTop = Math.max(0, (earliest / 60) * HOUR_PX - HOUR_PX / 2);
    // When the visible range changes, and once more when its events arrive; not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDay, days.length, eventsByDay.size > 0]);

  function dropProps(day: string) {
    return {
      onDragOver: (event: React.DragEvent) => {
        event.preventDefault();
        setDragOver(day);
      },
      onDragLeave: () => setDragOver((current) => (current === day ? null : current)),
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        setDragOver(null);
        const taskId = event.dataTransfer.getData("text/task-id");
        if (taskId) onDropTask(day, taskId);
      },
    };
  }

  return (
    // No scroll anchoring: the all-day lane grows as data loads and must not push the hours.
    <div ref={scroller} className="max-h-[72vh] overflow-y-auto [overflow-anchor:none]">
      {/* Sticky header: weekday, date and the all-day lane. */}
      <div className="sticky top-0 z-50 border-b border-border bg-elevated" style={{ display: "grid", gridTemplateColumns: columns }}>
        <div />
        {days.map((day) => {
          const date = new Date(dayStart(day));
          const isToday = day === today;
          return (
            <button
              key={day}
              type="button"
              className="flex flex-col items-center gap-0.5 pt-2 pb-1 hover:bg-interactive"
              aria-label={t("calendar.openDay", { day })}
              onClick={() => onOpenDay(day)}
            >
              <span className={cn("text-[11px] uppercase", isToday ? "text-status-progress" : "text-fg-muted")}>
                {date.toLocaleDateString(language, { weekday: "short" })}
              </span>
              <span
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-full text-[20px]",
                  isToday ? "bg-status-progress text-white" : "text-fg",
                )}
              >
                {date.getDate()}
              </span>
            </button>
          );
        })}
        <div className="flex items-start justify-end pr-1.5 pt-1 text-[10px] text-fg-muted">{t("calendar.allDayShort")}</div>
        {days.map((day) => {
          const allDay = (eventsByDay.get(day) ?? []).filter((event) => event.all_day);
          const tasks = tasksByDay.get(day) ?? [];
          const shownEvents = allDay.slice(0, ALL_DAY_ROWS);
          const shownTasks = tasks.slice(0, Math.max(0, ALL_DAY_ROWS - shownEvents.length));
          const hidden = allDay.length + tasks.length - shownEvents.length - shownTasks.length;
          return (
            <div
              key={day}
              className={cn("flex min-h-7 flex-col gap-0.5 border-l border-border-subtle px-0.5 py-1", dragOver === day && "bg-interactive")}
              {...dropProps(day)}
            >
              {shownEvents.map((event) => (
                <a
                  key={event.id}
                  href={event.url ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  title={`${event.title} · ${event.calendar}`}
                  className="truncate rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium hover:brightness-110"
                  style={{ background: event.color, color: contrastInk(event.color) }}
                >
                  {event.title || t("common.untitled")}
                </a>
              ))}
              {shownTasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  draggable
                  title={task.title}
                  className={cn(
                    "flex items-center gap-1 truncate rounded-[4px] border border-border px-1.5 py-0.5 text-left text-[11px] hover:bg-interactive",
                    task.done && "text-fg-muted line-through",
                  )}
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/task-id", task.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={() => onOpenDay(day)}
                >
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-fg-muted" aria-hidden />
                  <span className="truncate">{task.title || t("common.untitled")}</span>
                </button>
              ))}
              {hidden > 0 ? (
                <button type="button" className="px-1.5 text-left text-[11px] text-fg-muted hover:text-fg" onClick={() => onOpenDay(day)}>
                  {t("calendar.more", { count: String(hidden) })}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Hour rows. */}
      <div className="relative" style={{ display: "grid", gridTemplateColumns: columns }}>
        <div className="relative" style={{ height: 24 * HOUR_PX }}>
          {HOURS.slice(1).map((hour) => (
            <span
              key={hour}
              className="absolute right-1.5 -translate-y-1/2 font-mono text-[10px] text-fg-muted"
              style={{ top: hour * HOUR_PX }}
            >
              {formatMinutes(hour * 60)}
            </span>
          ))}
        </div>
        {days.map((day) => {
          const placed = layoutDay(eventsByDay.get(day) ?? [], day);
          const nowMin = day === today ? minutesNow(day, now) : null;
          return (
            <div
              key={day}
              className={cn("relative border-l border-border-subtle", dragOver === day && "bg-interactive/50")}
              style={{ height: 24 * HOUR_PX }}
              {...dropProps(day)}
            >
              {HOURS.slice(1).map((hour) => (
                <div key={hour} className="absolute inset-x-0 border-t border-border-subtle" style={{ top: hour * HOUR_PX }} />
              ))}
              {placed.map((entry) => {
                const { event } = entry;
                const ink = contrastInk(event.color);
                // Google-style cascade: each column starts further right, every event but the
                // last stretches past its slot, and later ones are drawn on top.
                const slot = 100 / entry.columns;
                const left = entry.column * slot;
                const width = entry.column === entry.columns - 1 ? 100 - left : Math.min(100 - left, slot * 1.7);
                const roomy = entry.height >= 36;
                return (
                  <a
                    key={event.id}
                    href={event.url ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    title={`${event.title}\n${formatMinutes(entry.startMin)}–${formatMinutes(entry.endMin)} · ${event.calendar}${
                      event.location ? `\n${event.location}` : ""
                    }`}
                    className={cn(
                      "absolute overflow-hidden rounded-[6px] border border-elevated px-1.5 text-[11px] leading-tight hover:!z-30 hover:brightness-110",
                      roomy ? "py-1" : "flex items-center gap-1 py-0",
                    )}
                    style={{
                      top: entry.top,
                      height: entry.height,
                      left: `calc(${left}% + 1px)`,
                      width: `calc(${width}% - 3px)`,
                      zIndex: entry.column + 1,
                      background: event.color,
                      color: ink,
                    }}
                  >
                    <span className="block truncate font-medium">{event.title || t("common.untitled")}</span>
                    <span className={cn("truncate opacity-80", roomy ? "block" : "shrink-0")}>
                      {entry.continuesBefore ? "…" : formatMinutes(entry.startMin)}–
                      {entry.continuesAfter ? "…" : formatMinutes(entry.endMin)}
                    </span>
                    {roomy && entry.height >= 60 && event.location ? (
                      <span className="block truncate opacity-80">{event.location}</span>
                    ) : null}
                  </a>
                );
              })}
              {nowMin !== null ? (
                <div className="pointer-events-none absolute inset-x-0 z-40" style={{ top: (nowMin / 60) * HOUR_PX }}>
                  <div className="absolute -left-1 -top-1 h-2 w-2 rounded-full bg-status-blocked" />
                  <div className="border-t-2 border-status-blocked" />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
