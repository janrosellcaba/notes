import type { ItemPriority } from "../types/api";
import { addDays, todayISO } from "./dates";

/**
 * Quick-capture syntax, recognised as whole words anywhere in the line:
 *   #project        project by name (accents, case and spaces ignored; unique prefix ok)
 *   !  / !!         high / urgent priority
 *   avui, demà      today, tomorrow (also es/en: hoy, mañana, today, tomorrow…)
 *   dl … dg         next weekday, never today (also dilluns, lunes, mon, monday…)
 *   15/12, 15/12/27 a calendar date; a day/month already past rolls to next year
 * Unrecognised tokens stay in the title.
 */

export type QuickProject = { id: string; name: string };

export type QuickParse = {
  title: string;
  projectId: string | null;
  priority: ItemPriority | null;
  dueOn: string | null;
  /** The raw tokens that were consumed, for a preview. */
  tokens: string[];
};

export function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

const RELATIVE: Record<string, number> = {
  avui: 0,
  hoy: 0,
  today: 0,
  dema: 1,
  manana: 1,
  tomorrow: 1,
  tmrw: 1,
  passatdema: 2,
};

// 0 = Sunday, as Date.getDay(). Short es/en forms are left out on purpose:
// "mon", "mar", "dom"… collide with everyday Catalan words (món, mar).
const WEEKDAYS: Record<string, number> = {
  dg: 0, diumenge: 0, domingo: 0, sunday: 0,
  dl: 1, dilluns: 1, lunes: 1, monday: 1,
  dm: 2, dimarts: 2, martes: 2, tuesday: 2,
  dc: 3, dimecres: 3, miercoles: 3, wednesday: 3,
  dj: 4, dijous: 4, jueves: 4, thursday: 4,
  dv: 5, divendres: 5, viernes: 5, friday: 5,
  ds: 6, dissabte: 6, sabado: 6, saturday: 6,
};

const DATE_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/;

function isoOf(year: number, month: number, day: number): string | null {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return todayISO(date);
}

export function parseDateToken(token: string, today: string): string | null {
  const key = normalizeName(token);
  if (key in RELATIVE) return addDays(today, RELATIVE[key] ?? 0);
  if (key in WEEKDAYS) {
    const [y, m, d] = today.split("-").map(Number);
    const current = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getDay();
    const target = WEEKDAYS[key] ?? 0;
    const delta = ((target - current + 7) % 7) || 7;
    return addDays(today, delta);
  }
  const match = DATE_RE.exec(token);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const [thisYear] = today.split("-").map(Number);
  if (match[3]) {
    const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    return isoOf(year, month, day);
  }
  const candidate = isoOf(thisYear ?? 0, month, day);
  if (candidate === null) return null;
  return candidate < today ? isoOf((thisYear ?? 0) + 1, month, day) : candidate;
}

export function matchProject(query: string, projects: QuickProject[]): QuickProject | null {
  const key = normalizeName(query);
  if (!key) return null;
  const exact = projects.filter((project) => normalizeName(project.name) === key);
  if (exact.length === 1) return exact[0] ?? null;
  const prefix = projects.filter((project) => normalizeName(project.name).startsWith(key));
  return prefix.length === 1 ? (prefix[0] ?? null) : null;
}

/**
 * The project whose name appears in free text, such as a meeting title. Names shorter
 * than three characters are ignored; the longest match wins and a tie means no match.
 * Mirrors ``project_in_text`` on the server.
 */
export function projectInText<T extends QuickProject>(text: string, projects: T[]): T | null {
  const haystack = normalizeName(text);
  const found = projects
    .map((project) => ({ project, key: normalizeName(project.name) }))
    .filter((entry) => entry.key.length >= 3 && haystack.includes(entry.key))
    .sort((left, right) => right.key.length - left.key.length);
  if (found.length === 0) return null;
  if (found.length > 1 && found[0]!.key.length === found[1]!.key.length) return null;
  return found[0]!.project;
}

export function parseQuickTask(text: string, projects: QuickProject[], today = todayISO()): QuickParse {
  const kept: string[] = [];
  const tokens: string[] = [];
  let projectId: string | null = null;
  let priority: ItemPriority | null = null;
  let dueOn: string | null = null;

  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (projectId === null && word.startsWith("#") && word.length > 1) {
      const project = matchProject(word.slice(1), projects);
      if (project) {
        projectId = project.id;
        tokens.push(word);
        continue;
      }
    }
    if (priority === null && (word === "!" || word === "!!" || word === "!!!")) {
      priority = word === "!" ? "high" : "urgent";
      tokens.push(word);
      continue;
    }
    if (dueOn === null) {
      const date = parseDateToken(word, today);
      if (date) {
        dueOn = date;
        tokens.push(word);
        continue;
      }
    }
    kept.push(word);
  }

  return { title: kept.join(" "), projectId, priority, dueOn, tokens };
}

/** The `#partial` being typed at the caret, if any, for autocomplete. */
export function hashQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)#([^\s#]*)$/.exec(before);
  if (!match) return null;
  return { start: caret - match[1]!.length - 1, query: match[1] ?? "" };
}
