import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/ui/Button";
import { ContextBadge } from "../components/ui/ContextBadge";
import { EmptyState } from "../components/ui/EmptyState";
import { Kbd } from "../components/ui/Kbd";
import { PageHeader } from "../components/ui/PageHeader";
import { PriorityMark } from "../components/ui/PriorityMark";
import { errorMessage, listReview, reviewTask, undoReview, type ReviewAction } from "../lib/api";
import { addDays, formatShortDate, todayISO } from "../lib/dates";
import { FIELD } from "../lib/field";
import { useI18n, type MessageKey } from "../lib/i18n";
import { queryKeys } from "../lib/queryKeys";
import { isEditableTarget } from "../lib/shortcuts";
import { useUi } from "../stores/ui";
import type { Item } from "../types/api";

type Decision = { item: Item; action: ReviewAction; dueOn?: string };

const KEYS: Record<string, ReviewAction | "schedule-menu" | "skip" | "undo"> = {
  d: "done",
  k: "keep",
  s: "schedule-menu",
  b: "someday",
  x: "delete",
  j: "skip",
  ArrowRight: "skip",
  z: "undo",
};

const ACTION_LABEL: Record<ReviewAction, MessageKey> = {
  done: "review.didDone",
  keep: "review.didKeep",
  someday: "review.didSomeday",
  schedule: "review.didSchedule",
  delete: "review.didDelete",
};

const UPCOMING = 6;

function daysSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));
}

function nextMonday(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const weekday = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getDay();
  return addDays(today, ((8 - weekday) % 7) || 7);
}

function invalidateOtherViews(queryClient: ReturnType<typeof useQueryClient>, id: string) {
  // Not the review list itself: it would reshuffle under the user's hands.
  void queryClient.invalidateQueries({ queryKey: ["home"] });
  void queryClient.invalidateQueries({ queryKey: ["item", id] });
  void queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] === "items" && query.queryKey[1] !== "review",
  });
}

export function ReviewPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const pushToast = useUi((state) => state.pushToast);
  const today = todayISO();
  // Fetched once per visit; decisions are tracked locally so nothing jumps around.
  const queue = useQuery({
    queryKey: queryKeys.review(today),
    queryFn: () => listReview(today),
    refetchOnWindowFocus: false,
  });
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scheduling, setScheduling] = useState(false);

  const decided = new Set(decisions.map((decision) => decision.item.id));
  const open = (queue.data?.items ?? []).filter((item) => !decided.has(item.id));
  // Skipped tasks go to the back of the line.
  const ordered = [...open.filter((item) => !skipped.has(item.id)), ...open.filter((item) => skipped.has(item.id))];
  const current: Item | undefined = ordered.find((item) => item.id === focusId) ?? ordered[0];
  const upcoming = ordered.filter((item) => item.id !== current?.id).slice(0, UPCOMING);
  const total = open.length + decisions.length;
  const last = decisions[0];

  async function decide(action: ReviewAction, dueOn?: string) {
    if (!current || busy) return;
    setBusy(true);
    const item = current;
    try {
      await reviewTask(item.id, action, dueOn);
      setDecisions((list) => [{ item, action, dueOn }, ...list]);
      setFocusId(null);
      setScheduling(false);
      invalidateOtherViews(queryClient, item.id);
    } catch (error) {
      const message = errorMessage(error);
      if (message) pushToast(message);
    } finally {
      setBusy(false);
    }
  }

  async function undo(decision: Decision | undefined) {
    if (!decision || busy) return;
    setBusy(true);
    try {
      const restored = await undoReview(decision.item.id);
      setDecisions((list) => list.filter((entry) => entry.item.id !== decision.item.id));
      // Show the restored task again, with its restored fields.
      queryClient.setQueryData(queryKeys.review(today), (old: typeof queue.data) =>
        old ? { ...old, items: old.items.map((item) => (item.id === restored.id ? restored : item)) } : old,
      );
      setFocusId(restored.id);
      invalidateOtherViews(queryClient, restored.id);
    } catch (error) {
      const message = errorMessage(error);
      if (message) pushToast(message);
    } finally {
      setBusy(false);
    }
  }

  function skip() {
    if (!current) return;
    setSkipped((set) => new Set(set).add(current.id));
    setFocusId(null);
    setScheduling(false);
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.altKey || isEditableTarget(event.target)) return;
      if (useUi.getState().overlays.length > 0) return;
      const undoChord = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z";
      if ((event.metaKey || event.ctrlKey) && !undoChord) return;
      const action = undoChord ? "undo" : KEYS[event.key];
      if (!action) return;
      // Capture phase: "d" is also the global "today panel" shortcut.
      event.preventDefault();
      event.stopPropagation();
      if (action === "undo") void undo(decisions[0]);
      else if (action === "skip") skip();
      else if (action === "schedule-menu") setScheduling((value) => !value);
      else void decide(action);
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  function describe(decision: Decision): string {
    const label = t(ACTION_LABEL[decision.action]);
    return decision.action === "schedule" && decision.dueOn ? `${label} ${formatShortDate(decision.dueOn)}` : label;
  }

  const choices: { label: string; value: string }[] = [
    { label: t("task.today"), value: today },
    { label: t("task.tomorrow"), value: addDays(today, 1) },
    { label: t("review.nextMonday"), value: nextMonday(today) },
    { label: t("review.inAWeek"), value: addDays(today, 7) },
  ];

  const actions: { action: ReviewAction | "schedule-menu" | "skip"; label: MessageKey; help: MessageKey; key: string }[] = [
    { action: "done", label: "review.done", help: "review.helpDone", key: "D" },
    { action: "schedule-menu", label: "review.schedule", help: "review.helpSchedule", key: "S" },
    { action: "keep", label: "review.keep", help: "review.helpKeep", key: "K" },
    { action: "someday", label: "review.someday", help: "review.helpSomeday", key: "B" },
    { action: "delete", label: "review.delete", help: "review.helpDelete", key: "X" },
    { action: "skip", label: "review.skip", help: "review.helpSkip", key: "J" },
  ];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <PageHeader
        title={t("review.title")}
        actions={
          total > 0 ? (
            <span className="font-mono text-[13px] text-fg-muted">
              {decisions.length} / {total}
            </span>
          ) : null
        }
      >
        <p className="text-[13px] text-fg-muted">{t("review.detail")}</p>
      </PageHeader>

      {last ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-[10px] border border-border bg-elevated px-4 py-2.5 text-[13px]"
        >
          <span className="min-w-0 flex-1 truncate">
            <span className="text-fg-muted">{describe(last)} · </span>
            {last.item.title || t("common.untitled")}
          </span>
          <Button variant="consult" disabled={busy} onClick={() => void undo(last)}>
            {t("review.undo")} <Kbd>Z</Kbd>
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex flex-col gap-4">
          {queue.isPending ? <p className="font-mono text-[13px] text-fg-muted">{t("common.loading")}</p> : null}
          {!queue.isPending && !current ? (
            <EmptyState>{decisions.length > 0 ? t("review.finished") : t("review.empty")}</EmptyState>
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

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {actions.map((entry) => (
                  <button
                    key={entry.action}
                    type="button"
                    disabled={busy}
                    className={`flex items-start gap-3 rounded-[8px] border px-3 py-2 text-left hover:bg-interactive disabled:opacity-50 ${
                      entry.action === "delete" ? "border-border text-status-blocked" : "border-border"
                    } ${entry.action === "schedule-menu" && scheduling ? "bg-interactive" : ""}`}
                    onClick={() => {
                      if (entry.action === "skip") skip();
                      else if (entry.action === "schedule-menu") setScheduling((value) => !value);
                      else void decide(entry.action);
                    }}
                  >
                    <Kbd>{entry.key}</Kbd>
                    <span className="flex flex-col">
                      <span className="text-[13px] font-medium">{t(entry.label)}</span>
                      <span className="text-[12px] text-fg-muted">{t(entry.help)}</span>
                    </span>
                  </button>
                ))}
              </div>

              {scheduling ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
                  {choices.map((choice) => (
                    <Button
                      key={choice.value}
                      variant="consult"
                      disabled={busy}
                      onClick={() => void decide("schedule", choice.value)}
                    >
                      {choice.label}
                    </Button>
                  ))}
                  <input
                    type="date"
                    min={today}
                    aria-label={t("review.pickDate")}
                    className={`${FIELD} w-auto`}
                    onChange={(event) => {
                      if (event.target.value) void decide("schedule", event.target.value);
                    }}
                  />
                </div>
              ) : null}
              <p className="text-[12px] text-fg-muted">{t("review.safety")}</p>
            </article>
          ) : null}
        </div>

        <aside className="flex flex-col gap-4">
          {upcoming.length > 0 ? (
            <section>
              <h2 className="mb-1.5 text-[12px] text-fg-muted">
                {t("review.next")} · {ordered.length - 1}
              </h2>
              <ul className="flex flex-col">
                {upcoming.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 text-left text-[13px] text-fg-secondary hover:bg-interactive hover:text-fg"
                      title={t("review.jump")}
                      onClick={() => {
                        setFocusId(item.id);
                        setScheduling(false);
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: item.project?.context.color ?? "var(--color-fg-muted)" }}
                        aria-hidden
                      />
                      <span className="truncate">{item.title || t("common.untitled")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {decisions.length > 0 ? (
            <section>
              <h2 className="mb-1.5 text-[12px] text-fg-muted">{t("review.history")}</h2>
              <ul className="flex flex-col">
                {decisions.map((decision) => (
                  <li key={decision.item.id} className="flex min-h-8 items-center gap-2 px-1.5 text-[13px]">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{decision.item.title || t("common.untitled")}</span>
                      <span className="block text-[11px] text-fg-muted">{describe(decision)}</span>
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      className="shrink-0 rounded-md px-2 py-1 text-[12px] text-fg-secondary hover:bg-interactive hover:text-fg"
                      onClick={() => void undo(decision)}
                    >
                      {t("review.undo")}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
