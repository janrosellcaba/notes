import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/ui/Button";
import { ContextBadge } from "../components/ui/ContextBadge";
import { EmptyState } from "../components/ui/EmptyState";
import { Kbd } from "../components/ui/Kbd";
import { PageHeader } from "../components/ui/PageHeader";
import { PriorityMark } from "../components/ui/PriorityMark";
import { deleteItem, errorMessage, keepReviewed, listReview, patchItem } from "../lib/api";
import { invalidateItemViews } from "../lib/cache";
import { addDays, formatShortDate, todayISO } from "../lib/dates";
import { FIELD } from "../lib/field";
import { useI18n } from "../lib/i18n";
import { queryKeys } from "../lib/queryKeys";
import { isEditableTarget } from "../lib/shortcuts";
import { useUi } from "../stores/ui";
import type { Item } from "../types/api";

type Action = "done" | "keep" | "someday" | "delete" | "skip";

const KEYS: Record<string, Action | "schedule"> = {
  d: "done",
  k: "keep",
  s: "schedule",
  b: "someday",
  x: "delete",
  j: "skip",
  ArrowRight: "skip",
};

function daysSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));
}

function nextMonday(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const weekday = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getDay();
  return addDays(today, ((8 - weekday) % 7) || 7);
}

export function ReviewPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const pushToast = useUi((state) => state.pushToast);
  const today = todayISO();
  const queue = useQuery({ queryKey: queryKeys.review(today), queryFn: () => listReview(today) });
  // Handled ids leave the local queue at once; the server agrees on the next fetch.
  const [handled, setHandled] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [reviewed, setReviewed] = useState(0);

  const rows = (queue.data?.items ?? []).filter((item) => !handled.has(item.id));
  const current: Item | undefined = rows[0];
  const total = rows.length + reviewed;

  function advance(id: string, counts = true) {
    setHandled((previous) => new Set(previous).add(id));
    if (counts) setReviewed((value) => value + 1);
    setScheduling(false);
  }

  async function run(action: Action) {
    if (!current || busy) return;
    if (action === "skip") {
      advance(current.id, false);
      return;
    }
    setBusy(true);
    const id = current.id;
    try {
      if (action === "done") await patchItem(id, { status: "done" });
      else if (action === "someday") await patchItem(id, { status: "backlog" });
      else if (action === "keep") await keepReviewed(id);
      else await deleteItem(id);
      advance(id);
      invalidateItemViews(queryClient, id);
    } catch (error) {
      const message = errorMessage(error);
      if (message) pushToast(message);
    } finally {
      setBusy(false);
    }
  }

  async function schedule(dueOn: string) {
    if (!current || busy || !dueOn) return;
    setBusy(true);
    const id = current.id;
    try {
      await patchItem(id, { due_on: dueOn });
      advance(id);
      invalidateItemViews(queryClient, id);
    } catch (error) {
      const message = errorMessage(error);
      if (message) pushToast(message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      if (useUi.getState().overlays.length > 0) return;
      const action = KEYS[event.key];
      if (!action) return;
      // Capture phase: "d" is also the global "today panel" shortcut.
      event.preventDefault();
      event.stopPropagation();
      if (action === "schedule") setScheduling((value) => !value);
      else void run(action);
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  const choices: { label: string; value: string }[] = [
    { label: t("task.today"), value: today },
    { label: t("task.tomorrow"), value: addDays(today, 1) },
    { label: t("review.nextMonday"), value: nextMonday(today) },
    { label: t("review.inAWeek"), value: addDays(today, 7) },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <PageHeader
        title={t("review.title")}
        actions={
          total > 0 ? (
            <span className="font-mono text-[13px] text-fg-muted">
              {Math.min(reviewed + 1, total)} / {total}
            </span>
          ) : null
        }
      >
        <p className="text-[13px] text-fg-muted">{t("review.detail")}</p>
      </PageHeader>

      {queue.isPending ? <p className="font-mono text-[13px] text-fg-muted">{t("common.loading")}</p> : null}
      {!queue.isPending && !current ? (
        <EmptyState>{reviewed > 0 ? t("review.finished") : t("review.empty")}</EmptyState>
      ) : null}

      {current ? (
        <article className="flex flex-col gap-4 rounded-[12px] border border-border bg-elevated p-5">
          <div className="flex flex-wrap items-center gap-2">
            {current.project ? (
              <ContextBadge
                name={current.project.name}
                color={current.project.context.color}
                icon={current.project.context.icon}
              />
            ) : (
              <span className="text-[13px] text-fg-muted">{t("tasks.noProject")}</span>
            )}
            <PriorityMark priority={current.priority} showLabel />
            {current.status === "in_progress" ? (
              <span className="text-[13px] text-fg-secondary">{t("review.inProgress")}</span>
            ) : null}
          </div>
          <Link to={`/item/${current.id}`} className="text-[18px] font-medium hover:underline">
            {current.title || t("common.untitled")}
          </Link>
          <p className="font-mono text-[12px] text-fg-muted">
            {t("review.age")
              .replace("{created}", String(daysSince(current.created_at)))
              .replace("{touched}", String(daysSince(current.updated_at)))}
            {current.subtask_total > 0 ? ` · ${current.subtask_done}/${current.subtask_total}` : null}
            {current.due_on ? ` · ${t("review.wasDue")} ${formatShortDate(current.due_on)}` : null}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button variant="go" disabled={busy} onClick={() => void run("done")}>
              {t("review.done")} <Kbd>D</Kbd>
            </Button>
            <Button variant="consult" disabled={busy} onClick={() => setScheduling((value) => !value)}>
              {t("review.schedule")} <Kbd>S</Kbd>
            </Button>
            <Button variant="consult" disabled={busy} onClick={() => void run("keep")}>
              {t("review.keep")} <Kbd>K</Kbd>
            </Button>
            <Button variant="consult" disabled={busy} onClick={() => void run("someday")}>
              {t("review.someday")} <Kbd>B</Kbd>
            </Button>
            <Button variant="consult" tone="danger" disabled={busy} onClick={() => void run("delete")}>
              {t("review.delete")} <Kbd>X</Kbd>
            </Button>
            <Button variant="consult" disabled={busy} onClick={() => void run("skip")}>
              {t("review.skip")} <Kbd>J</Kbd>
            </Button>
          </div>

          {scheduling ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
              {choices.map((choice) => (
                <Button key={choice.value} variant="consult" disabled={busy} onClick={() => void schedule(choice.value)}>
                  {choice.label}
                </Button>
              ))}
              <input
                type="date"
                min={today}
                aria-label={t("review.pickDate")}
                className={`${FIELD} w-auto`}
                onChange={(event) => void schedule(event.target.value)}
              />
            </div>
          ) : null}
          <p className="text-[12px] text-fg-muted">{t("review.hint")}</p>
        </article>
      ) : null}
    </div>
  );
}
