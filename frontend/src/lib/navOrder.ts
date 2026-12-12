export type NavId = "home" | "tasks" | "review" | "summary" | "notes" | "meetings" | "calendar" | "projects" | "trash";

/**
 * Desktop sidebar primary destinations (Trash lives in the footer).
 * Notes and meetings are left out on purpose: the app is used as a task manager.
 * Their pages still answer at /notes and /meetings for existing items.
 */
export const DEFAULT_NAV_ORDER = [
  "home",
  "tasks",
  "review",
  "calendar",
  "projects",
  "summary",
] as const satisfies readonly Exclude<NavId, "trash">[];

/** Primary mobile tabs (More holds the rest). */
export const MOBILE_PRIMARY: readonly ("home" | "tasks")[] = ["home", "tasks"] as const;

export const MOBILE_MORE: readonly NavId[] = [
  "review",
  "calendar",
  "projects",
  "summary",
  "trash",
] as const;
