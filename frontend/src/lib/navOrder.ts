export type NavId = "home" | "tasks" | "review" | "notes" | "meetings" | "calendar" | "projects" | "trash";

/** Desktop sidebar primary destinations (Trash lives in the footer). */
export const DEFAULT_NAV_ORDER = [
  "home",
  "tasks",
  "review",
  "notes",
  "meetings",
  "calendar",
  "projects",
] as const satisfies readonly Exclude<NavId, "trash">[];

/** Primary mobile tabs (More holds the rest). */
export const MOBILE_PRIMARY: readonly ("home" | "tasks")[] = ["home", "tasks"] as const;

export const MOBILE_MORE: readonly NavId[] = [
  "review",
  "notes",
  "meetings",
  "calendar",
  "projects",
  "trash",
] as const;
