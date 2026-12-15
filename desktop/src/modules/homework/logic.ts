import type { Homework } from "@/core/api/types";
import { hasDate } from "@/core/dates";

export type HomeworkState = "overdue" | "open" | "done";

export function stateOf(h: Homework, today: string, doneLocally: boolean): HomeworkState {
  if (h.completed || doneLocally) return "done";
  return hasDate(h.dueDate) && h.dueDate < today ? "overdue" : "open";
}

export type HomeworkSort = "due" | "given" | "subject";

/** Open work first (overdue, then by the chosen order), done work last.
 * Work without the date it is sorted by comes after the dated work. */
export function sortHomework(items: Homework[], sort: HomeworkSort, state: (h: Homework) => HomeworkState, subject: (h: Homework) => string): Homework[] {
  const rank: Record<HomeworkState, number> = { overdue: 0, open: 1, done: 2 };
  const day = (d: string) => (hasDate(d) ? d : "9999-12-31");
  const by = (h: Homework) => (sort === "given" ? day(h.date) : sort === "subject" ? subject(h) + day(h.dueDate) : day(h.dueDate));
  return [...items].sort((a, b) => rank[state(a)] - rank[state(b)] || by(a).localeCompare(by(b)));
}
