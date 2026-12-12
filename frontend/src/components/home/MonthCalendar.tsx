import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { IconButton } from "../ui/IconButton";
import { SegmentedControl } from "../ui/SegmentedControl";
import { listItems, patchItem } from "../../lib/api";
import { mapItem, restoreLists, snapshotLists } from "../../lib/cache";
import { formatMinutes } from "../../lib/timeGrid";
import type { Item, ItemPatch } from "../../types/api";
import { todayISO } from "../../lib/dates";
import { useI18n } from "../../lib/i18n";
import { queryKeys } from "../../lib/queryKeys";
import { useUi, type CalendarView } from "../../stores/ui";
import { useCalendarEvents, type CalendarEvent } from "../../lib/calendar";
import { contrastInk } from "../../lib/color";
import { useDesktop } from "../../lib/useDesktop";
import { useEventDetails } from "../../stores/eventDetails";
import { DayPanel } from "./DayPanel";
import { TimeGrid, type GridTask } from "./TimeGrid";

function iso(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function monthDays(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

function weekDays(anchor: Date): Date[] {
  const day = (anchor.getDay() + 6) % 7;
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - day);
  return Array.from({ length: 7 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

function threeDays(anchor: Date): Date[] {
  return Array.from({ length: 3 }, (_, index) => new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + index));
}

type CalItem = {
  id: string;
  title: string;
  kind: "task" | "meeting";
  due_on?: string | null;
  scheduledAt?: string | null;
  durationMin?: number | null;
  color?: string | null;
};

const MONTH_ROOM = 3;

function rangeLabel(view: CalendarView, days: Date[], cursor: Date, language: string): string {
  if (view === "month") {
    return new Date(cursor.getFullYear(), cursor.getMonth(), 1).toLocaleDateString(language, { month: "long", year: "numeric" });
  }
  const first = days[0]!;
  const last = days[days.length - 1]!;
  if (view === "day") {
    return first.toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }
  const end = last.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
  const start =
    first.getMonth() === last.getMonth()
      ? String(first.getDate())
      : first.toLocaleDateString(language, { day: "numeric", month: "short" });
  return `${start} – ${end}`;
}

export function MonthCalendar({ projectId, titleQuery = "" }: { projectId?: string; titleQuery?: string }) {
  const { locale, t } = useI18n();
  const queryClient = useQueryClient();
  const pushToast = useUi((state) => state.pushToast);
  const contextId = useUi((state) => state.contextId);
  const view = useUi((state) => state.calendarView);
  const desktop = useDesktop();
  const setView = useUi((state) => state.setCalendarView);
  const openEvent = useEventDetails((state) => state.open);
  const [cursor, setCursor] = useState(() => new Date());
  const [selected, setSelected] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const language = locale === "en" ? "en-GB" : locale;
  const filters = {
    limit: 200,
    ...(projectId
      ? { project_id: projectId }
      : { context_id: contextId === "all" ? undefined : contextId }),
  };
  const tasks = useQuery({
    queryKey: queryKeys.items({ ...filters, type: "task" }),
    queryFn: () => listItems({ ...filters, type: "task", include_done: false }),
  });
  const meetings = useQuery({
    queryKey: queryKeys.items({ ...filters, type: "meeting" }),
    queryFn: () => listItems({ ...filters, type: "meeting" }),
  });
  const q = titleQuery.trim().toLowerCase();
  const byDay = useMemo(() => {
    const map = new Map<string, CalItem[]>();
    function add(day: string | null | undefined, item: CalItem) {
      if (!day || (q && !item.title.toLowerCase().includes(q))) return;
      const list = map.get(day) ?? [];
      list.push(item);
      map.set(day, list);
    }
    for (const item of tasks.data?.items ?? []) {
      add(item.due_on, {
        id: item.id,
        title: item.title,
        kind: "task",
        due_on: item.due_on,
        scheduledAt: item.scheduled_at ?? null,
        durationMin: item.duration_min ?? null,
        color: item.project?.color ?? null,
      });
    }
    for (const item of meetings.data?.items ?? []) {
      add(iso(new Date(item.created_at)), { id: item.id, title: item.title, kind: "meeting" });
    }
    return map;
  }, [tasks.data, meetings.data, q]);
  // Seven columns do not fit a phone: there the week view shows three days, like Google's app.
  const days =
    view === "month"
      ? monthDays(year, month)
      : view === "day"
        ? [cursor]
        : desktop
          ? weekDays(cursor)
          : threeDays(cursor);
  const dayKeys = days.map(iso);
  const calendar = useCalendarEvents(dayKeys[0]!, dayKeys[dayKeys.length - 1]!);
  const eventsByDay = useMemo(() => {
    if (!q) return calendar.byDay;
    const filtered = new Map<string, CalendarEvent[]>();
    for (const [day, events] of calendar.byDay) {
      filtered.set(day, events.filter((event) => event.title.toLowerCase().includes(q)));
    }
    return filtered;
  }, [calendar.byDay, q]);
  const tasksByDay = useMemo(() => {
    const map = new Map<string, GridTask[]>();
    for (const [day, items] of byDay) {
      map.set(
        day,
        items
          .filter((item) => item.kind === "task")
          .map((item) => ({
            id: item.id,
            title: item.title,
            done: false,
            scheduledAt: item.scheduledAt,
            durationMin: item.durationMin,
            color: item.color,
          })),
      );
    }
    return map;
  }, [byDay]);
  const today = todayISO();
  const label = rangeLabel(view, days, cursor, language);
  const weekday = new Date(2026, 10, 16);

  async function savePatch(itemId: string, patch: ItemPatch, preview: (item: Item) => Item) {
    const lists = snapshotLists(queryClient);
    mapItem(queryClient, itemId, preview);
    try {
      const saved = await patchItem(itemId, patch);
      mapItem(queryClient, itemId, () => saved);
    } catch (error) {
      restoreLists(queryClient, lists);
      pushToast(error instanceof Error ? error.message : t("editor.unavailable"));
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["items"] });
      await queryClient.invalidateQueries({ queryKey: ["home"] });
    }
  }

  /** Month view keeps any time block (it moves with the day); the week lane removes it. */
  function dropOnDay(day: string, itemId: string, unschedule = false) {
    setDragOver(null);
    void savePatch(itemId, unschedule ? { due_on: day, scheduled_at: null } : { due_on: day }, (item) => ({
      ...item,
      due_on: day,
      scheduled_at: unschedule || !item.scheduled_at ? null : `${day}T${item.scheduled_at.slice(11, 16)}`,
      duration_min: unschedule ? null : item.duration_min,
    }));
  }

  function scheduleTask(day: string, itemId: string, minutes: number) {
    const at = `${day}T${formatMinutes(minutes)}`;
    void savePatch(itemId, { scheduled_at: at }, (item) => ({
      ...item,
      due_on: day,
      scheduled_at: at,
      duration_min: item.duration_min ?? 60,
    }));
  }

  function resizeTask(itemId: string, minutes: number) {
    void savePatch(itemId, { duration_min: minutes }, (item) => ({ ...item, duration_min: minutes }));
  }

  function shift(delta: number) {
    if (view === "month") setCursor(new Date(year, month + delta, 1));
    else {
      const step = view === "day" ? 1 : desktop ? 7 : 3;
      setCursor(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + delta * step));
    }
  }

  return (
    <>
      <section className="overflow-hidden rounded-[10px] border border-border bg-elevated">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="min-h-8 rounded-[8px] border border-border px-3 text-[13px] hover:bg-interactive"
              onClick={() => setCursor(new Date())}
            >
              {t("task.today")}
            </button>
            <IconButton label={t("calendar.prev")} onClick={() => shift(-1)}>
              <ChevronLeft size={16} />
            </IconButton>
            <IconButton label={t("calendar.next")} onClick={() => shift(1)}>
              <ChevronRight size={16} />
            </IconButton>
            <h2 className="text-[15px] font-medium first-letter:uppercase">{label}</h2>
          </div>
          <div className="flex items-center gap-3">
            {calendar.reconnect.length > 0 ? (
              <Link to="/settings#integrations" className="text-[12px] text-status-blocked hover:underline">
                {t("calendar.reconnectHint")}
              </Link>
            ) : null}
            <SegmentedControl
              label={t("calendar.view")}
              value={view}
              onChange={setView}
              options={[
                { value: "day", label: t("calendar.day") },
                { value: "week", label: t("calendar.week") },
                { value: "month", label: t("calendar.month") },
              ]}
            />
          </div>
        </header>
        {view === "month" ? (
          <div className="grid grid-cols-7 px-2 py-2">
            {Array.from({ length: 7 }, (_, index) => (
              <p key={index} className="px-1 py-1 text-center text-[11px] uppercase text-fg-muted">
                {new Date(weekday.getFullYear(), weekday.getMonth(), weekday.getDate() + index).toLocaleDateString(language, {
                  weekday: "short",
                })}
              </p>
            ))}
            {days.map((day) => {
              const key = iso(day);
              const items = byDay.get(key) ?? [];
              const events = eventsByDay.get(key) ?? [];
              const outside = day.getMonth() !== month;
              const shownEvents = events.slice(0, MONTH_ROOM);
              const taskRoom = Math.max(0, MONTH_ROOM - shownEvents.length);
              const shownItems = items.slice(0, taskRoom);
              const hidden = events.length + items.length - shownEvents.length - shownItems.length;
              return (
                <div
                  key={key}
                  className={`min-h-24 border-t border-border-subtle px-1 py-1 ${dragOver === key ? "bg-interactive" : ""}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragOver(key);
                  }}
                  onDragLeave={() => setDragOver((current) => (current === key ? null : current))}
                  onDrop={(event) => {
                    event.preventDefault();
                    const itemId = event.dataTransfer.getData("text/task-id");
                    if (itemId) dropOnDay(key, itemId);
                  }}
                >
                  <button
                    type="button"
                    className="mb-0.5 flex w-full justify-center"
                    aria-label={t("calendar.openDay", { day: key })}
                    onClick={() => setSelected(key)}
                  >
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full text-[12px] ${
                        key === today
                          ? "bg-status-progress text-white"
                          : outside
                            ? "text-fg-muted hover:bg-interactive"
                            : "text-fg-secondary hover:bg-interactive"
                      }`}
                    >
                      {day.getDate()}
                    </span>
                  </button>
                  {shownEvents.map((event) =>
                    event.all_day ? (
                      <button
                        key={event.id}
                        type="button"
                        onClick={() => openEvent(event)}
                        title={`${event.title} · ${event.calendar}`}
                        className="mt-0.5 block w-full truncate rounded-[4px] px-1.5 py-px text-left text-[11px] font-medium hover:brightness-110"
                        style={{ background: event.color, color: contrastInk(event.color) }}
                      >
                        {event.title || t("common.untitled")}
                      </button>
                    ) : (
                      <button
                        key={event.id}
                        type="button"
                        onClick={() => openEvent(event)}
                        title={`${event.title} · ${event.calendar}`}
                        className="mt-0.5 flex w-full items-center gap-1 truncate rounded-[4px] px-1 text-left text-[11px] text-fg-secondary hover:bg-interactive"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: event.color }} aria-hidden />
                        <span className="shrink-0 font-mono text-fg-muted">
                          {new Date(event.start).toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" })}
                        </span>
                        <span className="truncate">{event.title || t("common.untitled")}</span>
                      </button>
                    ),
                  )}
                  {shownItems.map((item) =>
                    item.kind === "task" ? (
                      <button
                        key={item.id}
                        type="button"
                        draggable
                        className="mt-0.5 flex w-full items-center gap-1 truncate rounded-[4px] px-1 text-left text-[11px] text-fg hover:bg-interactive"
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/task-id", item.id);
                          event.dataTransfer.effectAllowed = "move";
                        }}
                        onClick={() => setSelected(key)}
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full border border-fg-muted" aria-hidden />
                        {item.scheduledAt ? (
                          <span className="shrink-0 font-mono text-fg-muted">{item.scheduledAt.slice(11, 16)}</span>
                        ) : null}
                        <span className="truncate">{item.title}</span>
                      </button>
                    ) : (
                      <Link key={item.id} to={`/item/${item.id}`} className="mt-0.5 block truncate px-1 text-[11px] text-fg hover:underline">
                        {item.title}
                      </Link>
                    ),
                  )}
                  {hidden > 0 ? (
                    <button type="button" className="mt-0.5 px-1 text-[11px] text-fg-muted hover:text-fg" onClick={() => setSelected(key)}>
                      {t("calendar.more", { count: String(hidden) })}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <TimeGrid
            days={dayKeys}
            today={today}
            eventsByDay={eventsByDay}
            tasksByDay={tasksByDay}
            language={language}
            onOpenDay={setSelected}
            onDropTask={(day, id) => dropOnDay(day, id, true)}
            onScheduleTask={scheduleTask}
            onResizeTask={resizeTask}
          />
        )}
        <p className="border-t border-border-subtle px-4 py-2 text-[12px] text-fg-muted">{t("calendar.dragHint")}</p>
      </section>
      {selected ? <DayPanel day={selected} projectId={projectId} onClose={() => setSelected(null)} /> : null}
    </>
  );
}
