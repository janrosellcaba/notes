import { eventTime, type CalendarEvent } from "../../lib/calendar";
import { useI18n } from "../../lib/i18n";
import { useEventDetails } from "../../stores/eventDetails";

/** Read-only list of calendar events; each opens its details and meeting prep. */
export function Agenda({ events }: { events: CalendarEvent[] }) {
  const { locale, t } = useI18n();
  const openEvent = useEventDetails((state) => state.open);
  const language = locale === "en" ? "en-GB" : locale;
  const sorted = [...events].sort((left, right) => {
    if (left.all_day !== right.all_day) return left.all_day ? -1 : 1;
    return left.start.localeCompare(right.start);
  });
  return (
    <ul className="flex flex-col">
      {sorted.map((event) => (
        <li key={event.id}>
          <button
            type="button"
            onClick={() => openEvent(event)}
            title={`${event.calendar} · ${event.account}`}
            className="flex min-h-9 w-full items-center gap-3 rounded-md px-1 text-left text-[13px] hover:bg-interactive"
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: event.color }} aria-hidden />
            <span className="w-24 shrink-0 font-mono text-[12px] text-fg-muted">
              {event.all_day ? t("calendar.allDay") : eventTime(event, language)}
            </span>
            <span className="min-w-0 flex-1 truncate">{event.title || t("common.untitled")}</span>
            {event.location ? (
              <span className="hidden max-w-48 truncate text-[12px] text-fg-muted sm:inline">{event.location}</span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
