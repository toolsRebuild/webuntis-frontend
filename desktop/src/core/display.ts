import type { Change, Element, Exam, Homework, Lesson, Slot } from "./api/types";
import type { SettingsStore } from "./settings";

/**
 * How codes are shown to the user. Every view goes through this class,
 * so naming (short codes, full names or both), per-subject overrides and
 * subject filters behave the same everywhere.
 *
 * The settings it reads are declared by the subjects module.
 */
export type NameMode = "short" | "long" | "both";

/** User overrides for one subject, keyed by its short code. */
export interface SubjectOverride {
  name?: string;
  color?: string;
  emoji?: string;
  hidden?: boolean;
}

export interface SubjectStyle {
  color?: string;
  emoji?: string;
}

export function elementName(el: Element, mode: NameMode): string {
  if (mode === "short" || !el.long) return el.short;
  if (mode === "long") return el.long;
  return `${el.long} (${el.short})`;
}

export function names(els: Element[], mode: NameMode, sep = ", "): string {
  return els.filter((e) => e.status !== "REMOVED").map((e) => elementName(e, mode)).join(sep);
}

/** A stable, pleasant colour for a subject code (used when subjects are
 * coloured by subject and the user picked no colour). */
export function autoColor(code: string): string {
  let hash = 0;
  for (const c of code) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 62% 48%)`;
}

/** Does a subject match a filter entry (short or long name, any case)? */
function matchesEntry(el: Element, entry: string): boolean {
  const e = entry.trim().toLowerCase();
  return el.short.toLowerCase() === e || (el.long ?? "").toLowerCase() === e;
}

/** A replaced lesson lost more time than this, in minutes. Less is a break, or
 * lessons that only begin and end a bit earlier. */
const MIN_LOST = 20;

function minutes(clock = ""): number {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
}

/** For how many minutes of the changed lesson the test is true for the lessons
 * that took place before and those that do now. */
function minutesWhere({ start = "", end = "", before = [], now = [] }: Change, test: (before: Slot[], now: Slot[]) => boolean): number {
  const clocks = [start, end, ...[...before, ...now].flatMap((l) => [l.start, l.end])].filter((t) => t >= start && t <= end).sort();
  let sum = 0;
  for (let i = 1; i < clocks.length; i++) {
    const during = (l: Slot) => l.start <= clocks[i - 1] && l.end >= clocks[i];
    if (test(before.filter(during), now.filter(during))) sum += minutes(clocks[i]) - minutes(clocks[i - 1]);
  }
  return sum;
}

export class Display {
  constructor(private readonly settings: SettingsStore) {}

  private mode(kind: "subjects" | "teachers" | "rooms"): NameMode {
    return this.settings.get<NameMode>(`ui.names.${kind}`, "short");
  }

  /** Field by field, so that a wrong value in the file does not cost the
   * other settings of the subject or those of the others. */
  override(code: string): SubjectOverride {
    const o = this.settings.get<Record<string, unknown> | null>(["subjects", "custom", code]);
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return { name: text(o?.name), color: text(o?.color), emoji: text(o?.emoji), hidden: o?.hidden === true };
  }

  /** One subject element, with the user's name override applied. */
  subjectName(el: Element): string {
    return this.override(el.short).name?.trim() || elementName(el, this.mode("subjects"));
  }

  subject(l: Pick<Lesson, "subjects"> & { info?: string }): string {
    const subjects = l.subjects.filter((s) => s.status !== "REMOVED");
    if (!subjects.length) return l.info || "Event";
    return subjects.map((s) => this.subjectName(s)).join(" / ");
  }

  teachers(els: Element[]): string {
    return names(els, this.mode("teachers"));
  }

  rooms(els: Element[]): string {
    return names(els, this.mode("rooms"));
  }

  /** Whether a subject list passes the hidden flags and only/except filter. */
  private keep(subjects: Element[]): boolean {
    // WebUntis marks a replaced subject as REMOVED and adds the new one beside
    // it. Only the subjects actually being taught decide visibility, otherwise
    // hiding the subject that was replaced hides the lesson that replaced it.
    // A lesson whose subjects are all removed has nothing that replaced them,
    // so it falls back to all of them: hiding that subject still hides the
    // lesson, as it did before the replaced subject was filtered out.
    const active = subjects.filter((s) => s.status !== "REMOVED");
    const shown = active.length ? active : subjects;
    if (shown.some((s) => this.override(s.short).hidden)) return false;
    const mode = this.settings.get<string>("filters.mode", "none");
    const entries = this.settings.get<string[]>("filters.subjects", []);
    if (mode === "none" || !entries.length) return true;
    const hit = shown.some((s) => entries.some((e) => matchesEntry(s, e)));
    // Events have no subject, so "only" hides them and "except" keeps them,
    // as `untis --only/--except` does. Unlike the CLI, removed subjects are
    // skipped when a lesson still has an active one: for [REL REMOVED, MATH]
    // "only REL" drops the lesson and "except REL" keeps it.
    return mode === "only" ? hit : !hit;
  }

  /** Lessons the user wants to see. */
  visibleLessons(lessons: Lesson[]): Lesson[] {
    const hideCancelled = this.settings.get<boolean>("filters.hideCancelled", false);
    const hideRemoved = this.settings.get<boolean>("filters.hideRemoved", false);
    return lessons.filter((l) => this.keep(l.subjects) && !(hideCancelled && l.cancelled) && !(hideRemoved && l.removed));
  }

  visibleExams(exams: Exam[]): Exam[] {
    return exams.filter((e) => this.keep(e.subjects));
  }

  visibleHomework(items: Homework[]): Homework[] {
    return items.filter((h) => this.keep(h.subjects));
  }

  /**
   * Changes in what the user wants to see. Messages have no subject to filter
   * by.
   *
   * A lesson whose subject changes comes as a dropped and an added one. If the
   * new subject is hidden, the added one stays anyway, because the lesson would
   * otherwise vanish without a word.
   */
  visibleChanges(changes: Change[]): Change[] {
    const hideCancelled = this.settings.get<boolean>("filters.hideCancelled", false);
    const hideRemoved = this.settings.get<boolean>("filters.hideRemoved", false);
    const kept = (c: Change | Slot) => this.keep(c.subjects ?? []);
    const allowed = (c: Change | Slot) => !(hideCancelled && c.cancelled) && !(hideRemoved && c.removed);
    const shown = (c: Change | Slot) => kept(c) && allowed(c);

    const length = (l: Change | Slot) => minutes(l.end) - minutes(l.start);

    // Fewer lessons that the user attends than before, and more of the hidden
    // one. Those that are cancelled now count as attended.
    const replaces = (a: Change) => {
      const same = (l: Slot) => l.subject === a.subject;
      const lost = minutesWhere(a, (before, now) => {
        const attended = before.filter(shown);
        const off = (list: Slot[], subject: string) => list.filter((l) => l.subject === subject && kept(l) && !allowed(l)).length;
        const newlyOff = [...new Set(attended.map((l) => l.subject))].reduce((n, s) => n + Math.max(0, off(now, s) - off(before, s)), 0);
        return attended.length > now.filter(shown).length + newlyOff && before.filter(same).length < now.filter(same).length;
      });
      // Half of the shortest lesson is enough if there are very short ones.
      return lost > Math.min(MIN_LOST, ...[a, ...(a.before ?? []).filter(shown)].map((l) => length(l) / 2));
    };
    // A new info text drops a lesson and adds it again. If it comes with a
    // state that the user hides, nothing is gone.
    const onlyHidden = (d: Change) => {
      const same = (l: Slot) => l.subject === d.subject;
      return (d.now ?? []).some((l) => same(l) && !allowed(l)) && minutesWhere(d, (before, now) => before.filter(same).length > now.filter(same).length) <= MIN_LOST;
    };
    return changes.filter((c) => {
      if (c.kind === "message-new") return true;
      if (c.kind === "lesson-added" && allowed(c) && replaces(c)) return true;
      return shown(c) && !(c.kind === "lesson-dropped" && onlyHidden(c));
    });
  }

  /**
   * Per-subject look. The colour applies to regular lessons (so states
   * like "cancelled" keep their meaning), and to everything when the
   * user chose to colour by subject everywhere.
   */
  subjectStyle(l: Pick<Lesson, "subjects"> & { status?: Lesson["status"] }): SubjectStyle {
    // The replaced subject stays first in the list, so colouring by
    // `subjects[0]` paints a substituted lesson in the colour and emoji of the
    // subject it no longer is. Use the first subject still being taught.
    const first = l.subjects.find((s) => s.status !== "REMOVED") ?? l.subjects[0];
    if (!first) return {};
    const o = this.override(first.short);
    const colorMode = this.settings.get<string>("subjects.colorMode", "status");
    const regular = !l.status || l.status === "regular";
    let color: string | undefined;
    if (colorMode !== "status" && (regular || colorMode === "always")) color = o.color || autoColor(first.short);
    else if (regular && o.color) color = o.color;
    return { color, emoji: o.emoji || undefined };
  }

  /** Every subject code seen in the given data, with its long name. */
  static collectSubjects(groups: { subjects: Element[] }[][]): Element[] {
    const map = new Map<string, Element>();
    for (const g of groups) for (const item of g) for (const s of item.subjects) if (!map.has(s.short) || (!map.get(s.short)!.long && s.long)) map.set(s.short, { short: s.short, long: s.long });
    return [...map.values()].sort((a, b) => a.short.localeCompare(b.short));
  }
}
