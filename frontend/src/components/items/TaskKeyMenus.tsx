import { useEffect, useMemo, useState } from "react";

import { addDays, todayISO } from "../../lib/dates";
import { useI18n, type MessageKey } from "../../lib/i18n";
import { normalizeName } from "../../lib/quickParse";
import { useProjectList } from "../../lib/queries";
import type { Item } from "../../types/api";
import { Kbd } from "../ui/Kbd";
import { Modal } from "../ui/Modal";

function nextMonday(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const weekday = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getDay();
  return addDays(today, ((8 - weekday) % 7) || 7);
}

const DATE_CHOICES: { key: string; label: MessageKey; due: (today: string) => string | null }[] = [
  { key: "a", label: "keys.dateToday", due: (today) => today },
  { key: "d", label: "keys.dateTomorrow", due: (today) => addDays(today, 1) },
  { key: "l", label: "keys.dateMonday", due: nextMonday },
  { key: "s", label: "keys.dateWeek", due: (today) => addDays(today, 7) },
  { key: "n", label: "keys.dateNone", due: () => null },
];

/** One letter picks a due date: a today, d tomorrow, l next Monday, s in a week, n none. */
export function DateKeyMenu({
  item,
  onPick,
  onClose,
}: {
  item: Item;
  onPick: (due: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const today = todayISO();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const choice = DATE_CHOICES.find((entry) => entry.key === event.key.toLowerCase());
      if (!choice) return;
      // Capture phase: keep d from also opening the global today panel.
      event.preventDefault();
      event.stopPropagation();
      onPick(choice.due(today));
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onPick, today]);
  return (
    <Modal title={t("keys.dateFor", { title: item.title })} onClose={onClose} className="max-w-[380px]">
      <div className="flex flex-col p-2">
        <p className="truncate px-2 pb-2 pt-1 text-[12px] text-fg-muted">{t("keys.dateFor", { title: item.title })}</p>
        {DATE_CHOICES.map((choice) => {
          const due = choice.due(today);
          return (
            <button
              key={choice.key}
              type="button"
              className="flex min-h-9 items-center gap-3 rounded-md px-2 text-left text-[13px] hover:bg-interactive"
              onClick={() => onPick(due)}
            >
              <Kbd>{choice.key.toUpperCase()}</Kbd>
              <span className="flex-1">{t(choice.label)}</span>
              {due ? <span className="font-mono text-[12px] text-fg-muted">{due}</span> : null}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/** Type to filter projects, arrows to move, Enter to move the task there. */
export function ProjectKeyMenu({
  item,
  onPick,
  onClose,
}: {
  item: Item;
  onPick: (projectId: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const projects = useProjectList("all");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const options = useMemo(() => {
    const key = normalizeName(query);
    const found = (projects.data?.projects ?? []).filter((project) => normalizeName(project.name).includes(key));
    return [...found.map((project) => ({ id: project.id as string | null, name: project.name, color: project.context.color })),
      ...(key ? [] : [{ id: null, name: t("keys.noProject"), color: "transparent" }])].slice(0, 9);
  }, [projects.data, query, t]);
  const safeActive = Math.min(active, Math.max(options.length - 1, 0));
  return (
    <Modal title={t("keys.projectFor", { title: item.title })} onClose={onClose} className="max-w-[420px]">
      <div className="flex flex-col p-2">
        <input
          autoFocus
          value={query}
          placeholder={t("keys.projectFor", { title: item.title })}
          className="mb-1 min-h-9 rounded-md border border-border bg-canvas px-2 text-[13px] outline-none focus:border-border-strong"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => Math.min(index + 1, options.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => Math.max(index - 1, 0));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const choice = options[safeActive];
              if (choice) onPick(choice.id);
            }
          }}
        />
        {options.map((option, index) => (
          <button
            key={option.id ?? "none"}
            type="button"
            className={`flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] ${
              index === safeActive ? "bg-interactive" : "hover:bg-interactive"
            } ${option.id === (item.project?.id ?? null) ? "font-medium" : ""}`}
            onMouseEnter={() => setActive(index)}
            onClick={() => onPick(option.id)}
          >
            <span className="h-2 w-2 shrink-0 rounded-full border border-border" style={{ background: option.color }} aria-hidden />
            <span className="truncate">{option.name}</span>
          </button>
        ))}
        {options.length === 0 ? <p className="px-2 py-2 text-[12px] text-fg-muted">{t("keys.noMatch")}</p> : null}
      </div>
    </Modal>
  );
}

export const LIST_KEYS: { keys: string; label: MessageKey }[] = [
  { keys: "J K", label: "keys.move" },
  { keys: "X", label: "keys.done" },
  { keys: "S", label: "keys.date" },
  { keys: "P", label: "keys.project" },
  { keys: "1-4", label: "keys.priority" },
  { keys: "[ ]", label: "keys.status" },
  { keys: "E", label: "keys.open" },
];

export function ListKeyLegend() {
  const { t } = useI18n();
  return (
    <p className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted md:flex">
      {LIST_KEYS.map((entry) => (
        <span key={entry.keys} className="inline-flex items-center gap-1">
          <Kbd>{entry.keys}</Kbd>
          {t(entry.label)}
        </span>
      ))}
    </p>
  );
}
