import { describe, expect, it } from "vitest";
import { Display, autoColor, elementName } from "./display";
import type { Change, ChangeKind, Slot } from "./api/types";
import { testContext } from "@/test/ctx";
import { lesson, snapshot } from "@/test/fixtures";
import subjects from "@/modules/subjects";

async function display(settings: Record<string, unknown> = {}) {
  const ctx = await testContext(snapshot(), [subjects], settings);
  return ctx.display;
}

const math = lesson("2026-10-05", "08:00", "08:50", "MATH");
const event = lesson("2026-10-05", "10:00", "10:50", "X", { subjects: [], event: true, status: "event", info: "Museum" });
const cancelled = lesson("2026-10-05", "09:00", "09:50", "ENG", { cancelled: true, status: "cancelled" });

describe("names", () => {
  it("formats elements in every mode", () => {
    const el = { short: "MATH", long: "Mathematics" };
    expect(elementName(el, "short")).toBe("MATH");
    expect(elementName(el, "long")).toBe("Mathematics");
    expect(elementName(el, "both")).toBe("Mathematics (MATH)");
    expect(elementName({ short: "R1" }, "long")).toBe("R1");
  });

  it("applies name modes and overrides", async () => {
    const d = await display({ ui: { names: { subjects: "long", teachers: "both" } }, subjects: { custom: { MATH: { name: "Maths" } } } });
    expect(d.subject(math)).toBe("Maths");
    expect(d.subject(cancelled)).toBe("ENG long");
    expect(d.subject(event)).toBe("Museum");
    expect(d.teachers(math.teachers)).toBe("Ms. Ambrose (AMB)");
  });
});

describe("overrides", () => {
  it("leave out single fields that do not fit", async () => {
    const custom = { MATH: { name: 5, color: "#ff0000", emoji: [], hidden: "no" }, ENG: null, GEO: "Geo", HIST: { name: "History", hidden: true } };
    const d = await display({ subjects: { custom } });
    expect(d.override("MATH")).toEqual({ color: "#ff0000", hidden: false });
    expect(["ENG", "GEO", "HIST"].map((short) => d.subjectName({ short }))).toEqual(["ENG", "GEO", "History"]);
    expect(d.override("HIST").hidden).toBe(true);
  });

  it("find a code by its whole name", async () => {
    const d = await display({ subjects: { custom: { "D.LK": { name: "German" } } } });
    expect(d.subjectName({ short: "D.LK" })).toBe("German");
    expect(d.subjectName({ short: "D" })).toBe("D");
    expect(d.subjectName({ short: "constructor" })).toBe("constructor"); // every object has one
  });
});

describe("filters", () => {
  const lessons = [math, event, cancelled];
  const subjectsOf = (ls: typeof lessons) => ls.map((l) => l.subjects[0]?.short ?? "event");

  it("only keeps listed subjects and drops events", async () => {
    const d = await display({ filters: { mode: "only", subjects: ["math LONG"] } }); // long name, any case
    expect(subjectsOf(d.visibleLessons(lessons))).toEqual(["MATH"]);
  });

  it("except hides listed subjects but keeps events", async () => {
    const d = await display({ filters: { mode: "except", subjects: ["math"] } });
    expect(subjectsOf(d.visibleLessons(lessons))).toEqual(["event", "ENG"]);
  });

  it("hides hidden subjects, cancelled and removed lessons", async () => {
    const d = await display({ subjects: { custom: { MATH: { hidden: true } } }, filters: { hideCancelled: true } });
    expect(subjectsOf(d.visibleLessons(lessons))).toEqual(["event"]);
    expect(d.visibleExams([{ id: "1", date: "", subjects: [{ short: "MATH" }], teachers: [], rooms: [] }])).toEqual([]);
  });
});

describe("visibleChanges", () => {
  const change = (kind: ChangeKind, ...subjects: string[]): Change => ({ kind, subjects: subjects.map((short) => ({ short, long: `${short} long` })) });
  const changes = [change("cancelled", "MATH"), change("exam-added", "ENG"), change("room-change"), change("message-new")];
  const kinds = async (settings: Record<string, unknown>) => (await display(settings)).visibleChanges(changes).map((c) => c.kind);

  it("follow the hidden subjects and the filter like the lessons do", async () => {
    expect(await kinds({})).toEqual(["cancelled", "exam-added", "room-change", "message-new"]);
    expect(await kinds({ subjects: { custom: { MATH: { hidden: true } } } })).toEqual(["exam-added", "room-change", "message-new"]);
    expect(await kinds({ filters: { mode: "except", subjects: ["math long"] } })).toEqual(["exam-added", "room-change", "message-new"]);
    // "only" hides events, which have no subject, but messages never had one
    expect(await kinds({ filters: { mode: "only", subjects: ["MATH"] } })).toEqual(["cancelled", "message-new"]);
  });

  it("leave out states that are hidden everywhere", async () => {
    const changes: Change[] = [
      { ...change("cancelled", "MATH"), cancelled: true },
      { ...change("lesson-added", "MATH"), cancelled: true }, // a cancellation with an info text
      { ...change("substitution", "MATH"), removed: true },
      change("room-change", "MATH"),
    ];
    const left = async (filters: Record<string, unknown>) => (await display({ filters })).visibleChanges(changes).map((c) => c.kind);
    expect(await left({ hideCancelled: true })).toEqual(["substitution", "room-change"]);
    expect(await left({ hideRemoved: true })).toEqual(["cancelled", "lesson-added", "room-change"]);
  });

  it("judge a replaced subject like the lesson itself", async () => {
    const d = await display({ subjects: { custom: { REL: { hidden: true } } } });
    const c: Change = { kind: "substitution", subjects: [{ short: "REL", status: "REMOVED" }, { short: "MATH" }] };
    expect(d.visibleChanges([c])).toEqual([c]);
  });

  describe("when the subject of a lesson changes", () => {
    const periods = [["08:00", "08:45"], ["08:55", "09:40"], ["10:00", "10:45"], ["10:55", "11:40"]];
    type Entry = Slot & { info: string };

    /** Reads "MATH 1-2, REL 3 x, !Trip 08:00-12:00": the lessons of a day with
     * their periods or times. x is a cancelled lesson, * a new info text and !
     * an event, which has no subject. */
    const day = (text: string): Entry[] =>
      text.split(", ").filter(Boolean).map((entry) => {
        const [name, time, mark = ""] = entry.split(" ");
        const [from, to = from] = time.split("-");
        const event = name.startsWith("!");
        const codes = event ? [] : name.split("+").map((short) => ({ short, long: `${short} long` }));
        return {
          start: from.includes(":") ? from : periods[+from - 1][0],
          end: to.includes(":") ? to : periods[+to - 1][1],
          subject: event ? name : name.split("+").sort().join(),
          subjects: codes,
          cancelled: mark.includes("x"),
          info: mark.replace("x", ""),
        };
      });

    /** What untisd reports for these two days. */
    const diff = (old: Entry[], cur: Entry[]): Change[] => {
      const during = (l: Entry, list: Entry[]) => list.filter((o) => o.start < l.end && l.start < o.end);
      const left = [...old];
      const changes = (kind: ChangeKind, lessons: Entry[]) =>
        lessons.map(({ info, ...l }): Change => ({ ...l, subjects: l.subjects ?? [], kind, date: "2026-10-05", before: during({ info, ...l }, old), now: during({ info, ...l }, cur) }));
      const added = cur.filter((l) => {
        const same = left.findIndex((o) => o.start === l.start && o.subject === l.subject && o.info === l.info);
        return same < 0 || !left.splice(same, 1);
      });
      return [...changes("lesson-added", added), ...changes("lesson-dropped", left)];
    };

    const onlyMath = { filters: { mode: "only", subjects: ["MATH"] } };
    const hideRel = { subjects: { custom: { REL: { hidden: true } } } };
    const hideRelAndCancelled = { ...hideRel, filters: { hideCancelled: true } };

    it.each<[string, Record<string, unknown>, string, string, string]>([
      // a hidden lesson takes the time of a shown one
      ["tell what replaces a lesson", hideRel, "MATH 1", "REL 1", "+REL -MATH"],
      ["tell it with the filter Only", onlyMath, "MATH 1", "GEO 1", "+GEO -MATH"],
      ["tell it for an event", onlyMath, "MATH 2", "!Trip 1-3", "+!Trip -MATH"],
      ["tell it beside another event", onlyMath, "MATH 1, !Trip 1", "!Museum 1", "+!Museum -MATH"],
      ["tell it for the first half of a double lesson", hideRel, "MATH 1-2", "REL 1, MATH 2", "+REL +MATH -MATH"],
      ["tell it for the second half", hideRel, "MATH 1-2", "MATH 1, REL 2", "+REL"],
      ["tell it for the second half with a new info text", hideRel, "MATH 1-2", "MATH 1 *, REL 2", "+MATH +REL -MATH"],
      ["tell it when a shown one takes the other half", hideRel, "MATH 1-2", "ENG 1, REL 2", "+ENG +REL -MATH"],
      ["tell it when the hidden one grows", hideRel, "MATH 1, REL 2", "REL 1-2", "+REL -MATH"],
      ["tell it when the hidden one grows and has a new info text", hideRel, "REL 1, MATH 2", "REL 1-2 *", "+REL -MATH"],
      ["tell it when the hidden one moves up", hideRel, "MATH 08:00-09:45, REL 10:00-11:45", "MATH 08:00-08:50, REL 08:55-10:50", "+REL"],
      ["tell it when a parallel lesson only gets a new info text", hideRel, "MATH 1, ENG 1", "REL 1, ENG 1 *", "+REL +ENG -MATH -ENG"],
      ["tell it for one of two parallel lessons", hideRel, "MATH 1, ENG 1", "REL 1, GEO 1", "+REL +GEO -MATH -ENG"],
      ["tell it for one of two parallel lessons of a subject", hideRel, "MATH 1, MATH 1", "MATH 1 *, REL 1", "+MATH +REL -MATH -MATH"],
      ["tell it for a second hidden one of a subject", hideRel, "REL 1, MATH 1", "REL 1 *, REL 1 *", "+REL +REL -MATH"],
      ["tell it when the new shown one is cancelled and hidden", hideRelAndCancelled, "MATH 1", "REL 1, ENG 1 x*", "+REL -MATH"],
      ["tell it for a short lesson", hideRel, "MATH 08:00-08:15", "REL 08:00-08:15", "+REL -MATH"],
      ["tell it when a longer one takes a short lesson", hideRel, "MATH 08:00-08:20", "REL 1", "+REL -MATH"],
      ["tell it from 21 minutes on", hideRel, "MATH 1", "REL 08:24-09:09", "+REL -MATH"],
      ["tell it beside one of the subject that was cancelled before", hideRelAndCancelled, "MATH 1 x, MATH 1", "MATH 1 x, REL 1", "+REL -MATH"],

      // nothing is lost, or not because of the hidden lesson
      ["stay quiet at another time", hideRel, "MATH 1", "REL 2", "-MATH"],
      ["stay quiet about 20 minutes", hideRel, "MATH 1", "REL 08:25-09:10", "-MATH"],
      ["stay quiet when a shown one takes the time as well", hideRel, "MATH 1", "REL 1, ENG 1-2", "+ENG -MATH"],
      ["stay quiet when a shown one takes the time that is lost", hideRel, "MATH 2", "REL 1-2, ENG 2", "+ENG -MATH"],
      ["stay quiet when the shown one goes on", hideRel, "MATH 1-2", "MATH 1, MATH 2, REL 2", "+MATH"],
      ["stay quiet when it becomes two lessons with a break", hideRel, "MATH 1-2", "MATH 1, MATH 2, REL 1-2", "+MATH"],
      ["stay quiet about a second hidden one in the half that goes on", hideRel, "MATH 1-2", "MATH 2, REL 1-2, REL 2", "+MATH +REL -MATH"],
      ["stay quiet about a new info text", hideRel, "REL 1, MATH 1", "REL 1 *", "-MATH"],
      ["stay quiet about another order of the subjects", hideRel, "ETH+REL 1, MATH 1", "REL+ETH 1 *", "-MATH"],
      ["stay quiet about what is hidden before and after", onlyMath, "GEO 1", "ENG 1", ""],
      ["stay quiet about a parallel hidden one that comes", hideRel, "MATH 1", "MATH 1, REL 1", ""],
      ["stay quiet about a cancelled one that comes", hideRelAndCancelled, "MATH 1", "REL 1 x", "-MATH"],
      ["stay quiet when the lesson was cancelled and hidden before", hideRelAndCancelled, "MATH 1 x", "REL 1", ""],
      ["stay quiet when everything begins a bit earlier", hideRel, "MATH 08:00-08:50, REL 08:55-09:45", "MATH 08:00-08:35, REL 08:40-09:15", ""],

      // cancelled with a new info text
      ["tell that a lesson is cancelled", {}, "MATH 1", "MATH 1 x*", "+MATH -MATH"],
      ["stay quiet about it when cancelled lessons are hidden", hideRelAndCancelled, "MATH 1", "MATH 1 x*", ""],
      ["stay quiet about it beside a hidden one", hideRelAndCancelled, "MATH 1", "MATH 1 x*, REL 1", ""],
      ["stay quiet about it for one half", hideRelAndCancelled, "MATH 1-2", "MATH 1, MATH 2 x*", ""],
      ["stay quiet about it for both halves", hideRelAndCancelled, "MATH 1-2", "MATH 1 x*, MATH 2 x*", ""],
      ["tell a new info text beside a cancelled one", hideRelAndCancelled, "MATH 1, ENG 1", "MATH 1 *, ENG 1 x", "+MATH -MATH"],
      ["tell a new one beside a cancelled one", hideRelAndCancelled, "", "MATH 1, MATH 1 x", "+MATH"],
      ["tell that another one is gone", hideRelAndCancelled, "MATH 1, MATH 1", "MATH 1 x*", "-MATH -MATH"],
    ])("%s", async (_, settings, old, cur, want) => {
      const changes = (await display(settings)).visibleChanges(diff(day(old), day(cur)));
      expect(changes.map((c) => (c.kind === "lesson-added" ? "+" : "-") + c.subject).join(" ")).toBe(want);
    });

    it("stay quiet about later changes of the hidden one", async () => {
      const change: Change = { kind: "room-change", subjects: [{ short: "REL", replaces: "MATH" }] };
      expect((await display(hideRel)).visibleChanges([change])).toEqual([]);
    });
  });
});

describe("subjectStyle", () => {
  it("keeps status colours unless asked to colour by subject", async () => {
    const d = await display({ subjects: { custom: { MATH: { color: "#ff0000", emoji: "📐" }, ENG: { color: "#00ff00" } } } });
    expect(d.subjectStyle(math)).toEqual({ color: "#ff0000", emoji: "📐" });
    expect(d.subjectStyle(cancelled).color).toBeUndefined();
    expect(d.subjectStyle(event)).toEqual({});
  });

  it("generates colours in subject mode and colours everything in always mode", async () => {
    const d = await display({ subjects: { colorMode: "subject" } });
    expect(d.subjectStyle(math).color).toBe(autoColor("MATH"));
    expect(d.subjectStyle(cancelled).color).toBeUndefined();
    const always = await display({ subjects: { colorMode: "always" } });
    expect(always.subjectStyle(cancelled).color).toBe(autoColor("ENG"));
  });

  it("auto colours are stable and distinct", () => {
    expect(autoColor("MATH")).toBe(autoColor("MATH"));
    expect(autoColor("MATH")).not.toBe(autoColor("ENG"));
  });
});

describe("collectSubjects", () => {
  it("dedupes and prefers entries with long names", () => {
    const got = Display.collectSubjects([[{ subjects: [{ short: "B" }, { short: "A" }] }], [{ subjects: [{ short: "B", long: "Bee" }] }]]);
    expect(got).toEqual([{ short: "A", long: undefined }, { short: "B", long: "Bee" }]);
  });
});

describe("replaced subjects", () => {
  // WebUntis keeps the replaced subject on the lesson with status REMOVED and
  // puts the subject that replaced it beside it, so `REL` becomes `MATH` here.
  const replaced = lesson("2026-10-07", "08:00", "08:50", "REL", {
    subjects: [{ short: "REL", status: "REMOVED" }, { short: "MATH" }],
    substitution: true,
  });

  it("keeps the lesson when the replaced subject is hidden", async () => {
    const d = await display({ subjects: { custom: { REL: { hidden: true } } } });
    expect(d.visibleLessons([replaced])).toHaveLength(1);
    expect(d.subject(replaced)).toBe("MATH");
  });

  it("does not match filters through the replaced subject", async () => {
    const onlyRel = await display({ filters: { mode: "only", subjects: ["REL"] } });
    expect(onlyRel.visibleLessons([replaced])).toEqual([]);
    const onlyMath = await display({ filters: { mode: "only", subjects: ["MATH"] } });
    expect(onlyMath.visibleLessons([replaced])).toHaveLength(1);
    const exceptRel = await display({ filters: { mode: "except", subjects: ["REL"] } });
    expect(exceptRel.visibleLessons([replaced])).toHaveLength(1);
  });

  it("styles the lesson by the subject that replaced it", async () => {
    const d = await display({ subjects: { custom: { REL: { color: "#ff0000", emoji: "🕊" }, MATH: { color: "#0000ff", emoji: "📐" } } } });
    expect(d.subjectStyle(replaced)).toEqual({ color: "#0000ff", emoji: "📐" });
  });

  it("keeps the lesson hidden when every subject on it is removed", async () => {
    const allRemoved = lesson("2026-10-07", "09:00", "09:50", "REL", { subjects: [{ short: "REL", status: "REMOVED" }] });
    const d = await display({ subjects: { custom: { REL: { hidden: true } } } });
    expect(d.visibleLessons([allRemoved])).toEqual([]);
  });

  it("matches filters on the only subject there is when all are removed", async () => {
    const allRemoved = lesson("2026-10-07", "09:00", "09:50", "REL", { subjects: [{ short: "REL", status: "REMOVED" }] });
    const onlyRel = await display({ filters: { mode: "only", subjects: ["REL"] } });
    expect(onlyRel.visibleLessons([allRemoved])).toHaveLength(1);
    const exceptRel = await display({ filters: { mode: "except", subjects: ["REL"] } });
    expect(exceptRel.visibleLessons([allRemoved])).toEqual([]);
  });

  it("falls back to the first subject when every subject is removed", async () => {
    const allRemoved = lesson("2026-10-07", "09:00", "09:50", "REL", { subjects: [{ short: "REL", status: "REMOVED" }] });
    const d = await display({ subjects: { custom: { REL: { color: "#ff0000" } } } });
    expect(d.subjectStyle(allRemoved).color).toBe("#ff0000");
  });
});
