import type { CalendarEvent } from "./calendar";

export const HOUR_PX = 48;
const MIN_HEIGHT_PX = 20;
const DAY_MS = 86_400_000;

export type PlacedEvent = {
  event: CalendarEvent;
  /** Minutes from local midnight, clipped to the day. */
  startMin: number;
  endMin: number;
  top: number;
  height: number;
  /** Column inside its overlap cluster, and how many columns the cluster has. */
  column: number;
  columns: number;
  /** Starts before this day or ends after it. */
  continuesBefore: boolean;
  continuesAfter: boolean;
};

export function dayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getTime();
}

/**
 * Lay out one day's timed events like Google Calendar's week view:
 * events that overlap share the width side by side, the others take it all.
 */
export function layoutDay(events: CalendarEvent[], day: string): PlacedEvent[] {
  const from = dayStart(day);
  // Next local midnight, robust to DST (23 or 25 hour days).
  const next = new Date(from + DAY_MS + 3 * 3_600_000);
  const to = new Date(next.getFullYear(), next.getMonth(), next.getDate()).getTime();

  const segments = events
    .filter((event) => !event.all_day)
    .map((event) => {
      const start = Date.parse(event.start);
      const end = Math.max(Date.parse(event.end), start);
      return { event, start: Math.max(start, from), end: Math.min(end, to), rawStart: start, rawEnd: end };
    })
    // Keep real overlap with the day, plus zero-length events that start inside it.
    .filter(
      (segment) =>
        segment.end > segment.start ||
        (segment.rawStart === segment.rawEnd && segment.rawStart >= from && segment.rawStart < to),
    )
    .sort((left, right) => left.start - right.start || right.end - right.start - (left.end - left.start));

  const placed: PlacedEvent[] = [];
  let cluster: PlacedEvent[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;

  function closeCluster() {
    for (const entry of cluster) entry.columns = columnEnds.length;
    cluster = [];
    columnEnds = [];
  }

  for (const segment of segments) {
    if (segment.start >= clusterEnd) closeCluster();
    // Very short events still need room on screen, so they occupy at least MIN_HEIGHT.
    const visibleEnd = Math.max(segment.end, segment.start + (MIN_HEIGHT_PX / HOUR_PX) * 3_600_000);
    let column = columnEnds.findIndex((end) => end <= segment.start);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(visibleEnd);
    } else {
      columnEnds[column] = visibleEnd;
    }
    clusterEnd = Math.max(clusterEnd, visibleEnd);
    const startMin = (segment.start - from) / 60_000;
    const endMin = (segment.end - from) / 60_000;
    const entry: PlacedEvent = {
      event: segment.event,
      startMin,
      endMin,
      top: (startMin / 60) * HOUR_PX,
      height: Math.max(((endMin - startMin) / 60) * HOUR_PX, MIN_HEIGHT_PX),
      column,
      columns: 1,
      continuesBefore: segment.rawStart < from,
      continuesAfter: segment.rawEnd > to,
    };
    cluster.push(entry);
    placed.push(entry);
  }
  closeCluster();
  return placed;
}

export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return `${String(hours).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}
