import type { Homework } from "@/core/api/types";
import { hasDate } from "@/core/dates";

export type HomeworkState = "overdue" | "open" | "done";

export function stateOf(h: Homework, today: string, doneLocally: boolean): HomeworkState {
  if (h.completed || doneLocally) return "done";
  return hasDate(h.dueDate) && h.dueDate < today ? "overdue" : "open";
}

export type HomeworkSort = "due" | "given" | "subject";

/** Open work first (overdue, then by the chosen order), done work last.
 * Work without a due date comes after the dated work. */
export function sortHomework(items: Homework[], sort: HomeworkSort, state: (h: Homework) => HomeworkState, subject: (h: Homework) => string): Homework[] {
  const rank: Record<HomeworkState, number> = { overdue: 0, open: 1, done: 2 };
  const due = (h: Homework) => (hasDate(h.dueDate) ? h.dueDate : "9999-12-31");
  const by = (h: Homework) => (sort === "given" ? h.date : sort === "subject" ? subject(h) + due(h) : due(h));
  return [...items].sort((a, b) => rank[state(a)] - rank[state(b)] || by(a).localeCompare(by(b)));
}
