import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Copy } from "lucide-react";

import { EmptyState } from "../components/ui/EmptyState";
import { IconButton } from "../components/ui/IconButton";
import { PageHeader } from "../components/ui/PageHeader";
import { api } from "../lib/api";
import { addDays, todayISO } from "../lib/dates";
import { useI18n } from "../lib/i18n";
import { dayStart } from "../lib/timeGrid";
import { useUi } from "../stores/ui";
import type { Item } from "../types/api";

type Summary = { completed: Item[]; open_by_project: Record<string, number> };

type ProjectGroup = { id: string | null; name: string; items: Item[]; open: number };
type ClientGroup = { id: string; name: string; color: string; projects: ProjectGroup[]; total: number };

function mondayOf(day: string): string {
  const weekday = new Date(dayStart(day)).getDay();
  return addDays(day, -((weekday + 6) % 7));
}

function localInstant(day: string): string {
  return new Date(dayStart(day)).toISOString();
}

/** Completed tasks grouped by client (context), then project, biggest first. */
export function groupSummary(summary: Summary, noProject: string): ClientGroup[] {
  const clients = new Map<string, ClientGroup>();
  for (const item of summary.completed) {
    const context = item.project?.context ?? item.context;
    const clientId = context?.id ?? "none";
    let client = clients.get(clientId);
    if (!client) {
      client = { id: clientId, name: context?.name ?? noProject, color: context?.color ?? "#9ca3af", projects: [], total: 0 };
      clients.set(clientId, client);
    }
    const projectId = item.project?.id ?? null;
    let project = client.projects.find((entry) => entry.id === projectId);
    if (!project) {
      project = {
        id: projectId,
        name: item.project?.name ?? noProject,
        items: [],
        open: projectId ? (summary.open_by_project[projectId] ?? 0) : 0,
      };
      client.projects.push(project);
    }
    project.items.push(item);
    client.total += 1;
  }
  const sorted = [...clients.values()].sort((left, right) => right.total - left.total);
  for (const client of sorted) client.projects.sort((left, right) => right.items.length - left.items.length);
  return sorted;
}

export function SummaryPage() {
  const { locale, t } = useI18n();
  const language = locale === "en" ? "en-GB" : locale;
  const pushToast = useUi((state) => state.pushToast);
  const [monday, setMonday] = useState(() => mondayOf(todayISO()));
  const sunday = addDays(monday, 6);
  const range = { start: localInstant(monday), end: localInstant(addDays(monday, 7)) };
  const summary = useQuery({
    queryKey: ["summary", range.start, range.end],
    queryFn: () => api<Summary>(`/api/summary?${new URLSearchParams(range)}`),
  });
  const groups = useMemo(
    () => (summary.data ? groupSummary(summary.data, t("summary.noProject")) : []),
    [summary.data, t],
  );
  const total = summary.data?.completed.length ?? 0;
  const format = (day: string) =>
    new Date(dayStart(day)).toLocaleDateString(language, { day: "numeric", month: "short" });
  const label = `${format(monday)} – ${format(sunday)}`;

  async function copy() {
    const lines = [`${t("summary.title")} · ${label}`, ""];
    for (const client of groups) {
      lines.push(`## ${client.name} (${client.total})`);
      for (const project of client.projects) {
        lines.push(`### ${project.name}`);
        for (const item of project.items) lines.push(`- ${item.title}`);
      }
      lines.push("");
    }
    await navigator.clipboard.writeText(lines.join("\n").trim());
    pushToast(t("summary.copied"));
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <PageHeader
        title={t("summary.title")}
        actions={
          total > 0 ? (
            <button
              type="button"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-[8px] border border-border px-3 text-[13px] hover:bg-interactive"
              onClick={() => void copy()}
            >
              <Copy size={14} />
              {t("summary.copy")}
            </button>
          ) : null
        }
      >
        <p className="text-[13px] text-fg-muted">{t("summary.subtitle")}</p>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="min-h-8 rounded-[8px] border border-border px-3 text-[13px] hover:bg-interactive"
          onClick={() => setMonday(mondayOf(todayISO()))}
        >
          {t("summary.thisWeek")}
        </button>
        <IconButton label={t("calendar.prev")} onClick={() => setMonday(addDays(monday, -7))}>
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton label={t("calendar.next")} onClick={() => setMonday(addDays(monday, 7))}>
          <ChevronRight size={16} />
        </IconButton>
        <h2 className="text-[15px] font-medium">{label}</h2>
        {total > 0 ? (
          <span className="ml-auto font-mono text-[12px] text-fg-muted">{t("summary.closed", { count: String(total) })}</span>
        ) : null}
      </div>

      {summary.isPending ? null : groups.length === 0 ? (
        <EmptyState>{t("summary.empty")}</EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((client) => (
            <section key={client.id} className="rounded-[10px] border border-border bg-elevated">
              <header className="flex items-center gap-2 border-b border-border-subtle px-4 py-2.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: client.color }} aria-hidden />
                <h3 className="flex-1 text-[14px] font-medium">{client.name}</h3>
                <span className="font-mono text-[12px] text-fg-muted">{t("summary.closed", { count: String(client.total) })}</span>
              </header>
              <div className="flex flex-col gap-3 px-4 py-3">
                {client.projects.map((project) => (
                  <div key={project.id ?? "none"}>
                    <div className="mb-1 flex items-baseline gap-2">
                      {project.id ? (
                        <Link to={`/projects/${project.id}`} className="text-[13px] font-medium hover:underline">
                          {project.name}
                        </Link>
                      ) : (
                        <span className="text-[13px] font-medium">{project.name}</span>
                      )}
                      <span className="font-mono text-[11px] text-fg-muted">{project.items.length}</span>
                      {project.open > 0 ? (
                        <span className="text-[11px] text-fg-muted">· {t("summary.open", { count: String(project.open) })}</span>
                      ) : null}
                    </div>
                    <ul className="flex flex-col">
                      {project.items.map((item) => (
                        <li key={item.id}>
                          <Link
                            to={`/item/${item.id}`}
                            className="flex min-h-8 items-center gap-2 rounded-md px-1 text-[13px] hover:bg-interactive"
                          >
                            <span className="text-status-done" aria-hidden>
                              ✓
                            </span>
                            <span className="min-w-0 flex-1 truncate">{item.title}</span>
                            {item.completed_at ? (
                              <span className="font-mono text-[11px] text-fg-muted">
                                {new Date(item.completed_at).toLocaleDateString(language, { weekday: "short", day: "numeric" })}
                              </span>
                            ) : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
