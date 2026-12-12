import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, MapPin, Plus } from "lucide-react";

import { listItems } from "../../lib/api";
import { eventTime } from "../../lib/calendar";
import { todayISO } from "../../lib/dates";
import { useI18n } from "../../lib/i18n";
import { projectInText } from "../../lib/quickParse";
import { useProjectList } from "../../lib/queries";
import { queryKeys } from "../../lib/queryKeys";
import { useEventDetails } from "../../stores/eventDetails";
import { useUi } from "../../stores/ui";
import { Modal } from "../ui/Modal";
import { PriorityMark } from "../ui/PriorityMark";

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

/**
 * A calendar event with its meeting prep: the open tasks of the project whose name
 * appears in the event title (or one picked by hand), and a link back to Google.
 */
export function EventDetails() {
  const event = useEventDetails((state) => state.event);
  const close = useEventDetails((state) => state.close);
  if (!event) return null;
  return <EventDetailsDialog key={event.id} onClose={close} />;
}

function EventDetailsDialog({ onClose }: { onClose: () => void }) {
  const event = useEventDetails((state) => state.event)!;
  const { locale, t } = useI18n();
  const language = locale === "en" ? "en-GB" : locale;
  const openCapture = useUi((state) => state.openCapture);
  const projects = useProjectList("all");
  const all = useMemo(() => projects.data?.projects ?? [], [projects.data]);
  const matched = useMemo(() => projectInText(event.title, all), [event.title, all]);
  const [picked, setPicked] = useState<string | null>(null);
  const project = all.find((entry) => entry.id === picked) ?? matched;
  const today = todayISO();
  const filters = { type: "task" as const, project_id: project?.id, limit: 200 };
  const tasks = useQuery({
    queryKey: queryKeys.items(filters),
    queryFn: () => listItems(filters),
    enabled: Boolean(project),
  });
  const open = (tasks.data?.items ?? [])
    .filter((item) => item.status === "todo" || item.status === "in_progress")
    .sort(
      (left, right) =>
        (PRIORITY_RANK[left.priority ?? "none"] ?? 4) - (PRIORITY_RANK[right.priority ?? "none"] ?? 4) ||
        (left.due_on ?? "9999").localeCompare(right.due_on ?? "9999"),
    );

  const day = new Date(event.all_day ? `${event.start}T00:00` : event.start).toLocaleDateString(language, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <Modal title={event.title || t("common.untitled")} onClose={onClose} className="max-w-[520px]">
      <div className="flex flex-col gap-4 p-5">
        <header className="flex gap-3">
          <span className="mt-1.5 h-3 w-3 shrink-0 rounded-[3px]" style={{ background: event.color }} aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-medium leading-snug">{event.title || t("common.untitled")}</h2>
            <p className="text-[13px] text-fg-secondary first-letter:uppercase">
              {day} · {event.all_day ? t("calendar.allDay") : eventTime(event, language)}
            </p>
            {event.location ? (
              <p className="mt-1 flex items-center gap-1.5 text-[13px] text-fg-secondary">
                <MapPin size={13} className="shrink-0" />
                <span className="truncate">{event.location}</span>
              </p>
            ) : null}
            <p className="mt-1 text-[12px] text-fg-muted">
              {event.calendar} · {event.account}
            </p>
          </div>
        </header>

        <section className="flex flex-col gap-2 border-t border-border-subtle pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium">{t("event.prep")}</h3>
            <select
              aria-label={t("event.pick")}
              value={project?.id ?? ""}
              className="max-w-52 rounded-md border border-border bg-canvas px-2 py-1 text-[12px]"
              onChange={(change) => setPicked(change.target.value || null)}
            >
              <option value="">{t("event.pick")}</option>
              {all.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </div>
          {!project ? (
            <p className="text-[12px] text-fg-muted">{t("event.noMatch")}</p>
          ) : (
            <>
              <p className="text-[12px] text-fg-muted">{t("event.openTasks", { project: project.name })}</p>
              {tasks.isPending ? null : open.length === 0 ? (
                <p className="text-[13px] text-fg-muted">{t("event.noTasks")}</p>
              ) : (
                <ul className="flex max-h-64 flex-col overflow-y-auto">
                  {open.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={`/item/${item.id}`}
                        onClick={onClose}
                        className="flex min-h-8 items-center gap-2 rounded-md px-1 text-[13px] hover:bg-interactive"
                      >
                        <PriorityMark priority={item.priority} />
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {item.due_on ? (
                          <span
                            className={`font-mono text-[11px] ${item.due_on < today ? "text-status-blocked" : "text-fg-muted"}`}
                            title={item.due_on < today ? t("event.overdue") : undefined}
                          >
                            {item.due_on}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[12px] hover:bg-interactive"
                  onClick={() => {
                    onClose();
                    openCapture({ type: "task", projectId: project.id });
                  }}
                >
                  <Plus size={13} />
                  {t("event.addTask")}
                </button>
                <Link
                  to={`/projects/${project.id}`}
                  onClick={onClose}
                  className="inline-flex min-h-8 items-center rounded-md border border-border px-2.5 text-[12px] hover:bg-interactive"
                >
                  {t("event.openProject")}
                </Link>
              </div>
            </>
          )}
        </section>

        {event.url ? (
          <a
            href={event.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 self-start text-[12px] text-fg-secondary hover:text-fg hover:underline"
          >
            <ExternalLink size={13} />
            {t("event.openGoogle")}
          </a>
        ) : null}
      </div>
    </Modal>
  );
}
