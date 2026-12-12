import { create } from "zustand";

import type { CalendarEvent } from "../lib/calendar";

/** The calendar event whose details (and meeting prep) are open, from any view. */
export const useEventDetails = create<{
  event: CalendarEvent | null;
  open: (event: CalendarEvent) => void;
  close: () => void;
}>((set) => ({
  event: null,
  open: (event) => set({ event }),
  close: () => set({ event: null }),
}));
