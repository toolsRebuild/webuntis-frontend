import type { Change, ChangeKind } from "@/core/api/types";
import { hasDate, today } from "@/core/dates";
import type { I18n } from "@/core/i18n";

/** Change kinds in the order they appear in the settings, with labels. */
export const changeKinds: { kind: ChangeKind; label: string; defaultOn: boolean }[] = [
  { kind: "cancelled", label: "Cancelled lessons", defaultOn: true },
  { kind: "substitution", label: "Substitutions", defaultOn: true },
  { kind: "room-change", label: "Room changes", defaultOn: true },
  { kind: "removed", label: "Class removed from a lesson", defaultOn: true },
  { kind: "lesson-added", label: "Added lessons", defaultOn: true },
  { kind: "lesson-dropped", label: "Lessons that disappeared", defaultOn: false },
  { kind: "exam-added", label: "New exams", defaultOn: true },
  { kind: "exam-removed", label: "Removed exams", defaultOn: true },
  { kind: "homework-added", label: "New homework", defaultOn: true },
  { kind: "message-new", label: "New messages", defaultOn: true },
];

const titles: Record<ChangeKind, string> = {
  cancelled: "{subject} is cancelled",
  substitution: "Substitution in {subject}",
  "room-change": "Room change for {subject}",
  removed: "Your class was taken out of {subject}",
  "lesson-added": "Additional lesson: {subject}",
  "lesson-dropped": "{subject} was removed from the timetable",
  "exam-added": "New exam: {subject}",
  "exam-removed": "Exam removed: {subject}",
  "homework-added": "New homework in {subject}",
  "message-new": "New message",
};

export interface Described {
  title: string;
  body: string;
}

/** Human text for a change, e.g. "MATH is cancelled" / "Mon 5 Oct, 08:00". */
export function describe(i18n: I18n, c: Change, subjectName: (code: string) => string = (s) => s): Described {
  const subject = c.subject ? c.subject.split(",").map(subjectName).join(" / ") : "";
  const when = [hasDate(c.date) ? `${i18n.relativeDay(c.date, today())} (${i18n.date(c.date, "weekdayDay")})` : "", c.start ? i18n.time(c.start) : ""]
    .filter(Boolean)
    .join(", ");
  return {
    title: i18n.t(titles[c.kind], { subject }),
    body: [when, c.detail].filter(Boolean).join(" · "),
  };
}

/**
 * Minutes after midnight for a clock time as people type it: "6:30", "06:30",
 * "22", "22.00", with spaces around. null for anything else ("10 pm", "25:00").
 */
export function clockMinutes(value: string | null | undefined): number | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(String(value ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/** "6:30" -> "06:30", "" stays "" (off), null for an invalid time. */
export function normalizeClock(value: string): string | null {
  if (value.trim() === "") return "";
  const mins = clockMinutes(value);
  if (mins === null) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(mins / 60))}:${p(mins % 60)}`;
}

/**
 * Is now inside a quiet-hours range that may wrap midnight? Compares minutes,
 * not strings ("22:00" < "6:30" as strings). An empty or invalid end turns
 * quiet hours off.
 */
export function inQuietHours(now: string, from: string, to: string): boolean {
  const n = clockMinutes(now);
  const f = clockMinutes(from);
  const t = clockMinutes(to);
  if (n === null || f === null || t === null || f === t) return false;
  return f < t ? n >= f && n < t : n >= f || n < t;
}
