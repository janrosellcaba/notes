import { useQuery } from "@tanstack/react-query";

import { api } from "./api";
import { addDays } from "./dates";

export type CalendarSource = { id: string; name: string; color: string; active: boolean };

export type CalendarAccount = {
  id: string;
  provider: "google";
  email: string;
  needs_reconnect: boolean;
  sources: CalendarSource[];
};

export type CalendarAccounts = { configured: boolean; accounts: CalendarAccount[] };

export type CalendarEvent = {
  id: string;
  title: string;
  /** YYYY-MM-DD for all-day events, otherwise an ISO-8601 instant with offset. */
  start: string;
  /** Exclusive end, same shape as start. */
  end: string;
  all_day: boolean;
  location: string | null;
  url: string | null;
  calendar: string;
  color: string;
  account: string;
};

export type CalendarEvents = { events: CalendarEvent[]; reconnect: string[] };

export const CONNECT_GOOGLE_URL = "/api/calendar/google/connect";

export const calendarKeys = {
  accounts: ["calendar", "accounts"] as const,
  events: (from: string, to: string) => ["calendar", "events", from, to] as const,
};

export function listCalendarAccounts(): Promise<CalendarAccounts> {
  return api<CalendarAccounts>("/api/calendar/accounts");
}

export function setCalendarSource(id: string, active: boolean): Promise<void> {
  return api<void>(`/api/calendar/sources/${encodeURIComponent(id)}`, { method: "PATCH", body: { active } });
}

export function syncCalendarAccount(id: string): Promise<void> {
  return api<void>(`/api/calendar/accounts/${encodeURIComponent(id)}/sync`, { method: "POST" });
}

export function disconnectCalendarAccount(id: string): Promise<void> {
  return api<void>(`/api/calendar/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Local midnight of a YYYY-MM-DD day as an ISO instant with the device's offset. */
function localMidnight(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).toISOString();
}

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local days an event covers, end exclusive. */
export function eventDays(event: CalendarEvent): string[] {
  const first = event.all_day ? event.start : localDay(new Date(event.start));
  let last: string;
  if (event.all_day) {
    last = addDays(event.end, -1);
  } else {
    // An event ending exactly at midnight does not spill into the next day.
    const end = new Date(new Date(event.end).getTime() - 1);
    last = localDay(end);
  }
  if (last < first) last = first;
  const days: string[] = [];
  for (let day = first; day <= last && days.length < 62; day = addDays(day, 1)) days.push(day);
  return days;
}

export function eventTime(event: CalendarEvent, language: string): string {
  if (event.all_day) return "";
  const format = (iso: string) =>
    new Date(iso).toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  return `${format(event.start)}–${format(event.end)}`;
}

/** Events between two local days (inclusive), grouped by local day. */
export function useCalendarEvents(firstDay: string, lastDay: string) {
  const from = localMidnight(firstDay);
  const to = localMidnight(addDays(lastDay, 1));
  const query = useQuery({
    queryKey: calendarKeys.events(from, to),
    queryFn: () => api<CalendarEvents>(`/api/calendar/events?${new URLSearchParams({ start: from, end: to })}`),
    staleTime: 60_000,
    retry: false,
  });
  const byDay = new Map<string, CalendarEvent[]>();
  for (const event of query.data?.events ?? []) {
    for (const day of eventDays(event)) {
      const list = byDay.get(day) ?? [];
      list.push(event);
      byDay.set(day, list);
    }
  }
  return { byDay, reconnect: query.data?.reconnect ?? [], isPending: query.isPending };
}
