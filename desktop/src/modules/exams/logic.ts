import type { Exam } from "@/core/api/types";
import { hasDate } from "@/core/dates";

export interface ExamOptions {
  today: string;
  showPast: boolean;
  /** Only exams up to this many days ahead; 0 = no limit. */
  horizonDays?: number;
}

/** Upcoming exams first (soonest first), then past ones (latest first). An
 * exam without a date may still be ahead, so it ends the upcoming ones. */
export function sortExams(exams: Exam[], opt: ExamOptions): { upcoming: Exam[]; past: Exam[] } {
  const key = (e: Exam) => (hasDate(e.date) ? e.date : "9999-12-31") + (e.start ?? "");
  const isPast = (e: Exam) => hasDate(e.date) && e.date < opt.today;
  const upcoming = exams.filter((e) => !isPast(e)).sort((a, b) => key(a).localeCompare(key(b)));
  const past = opt.showPast ? exams.filter(isPast).sort((a, b) => key(b).localeCompare(key(a))) : [];
  return { upcoming, past };
}

export function examTitle(e: Exam): string {
  return e.name || e.type || "Exam";
}
