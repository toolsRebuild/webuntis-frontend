import { describe, expect, it } from "vitest";
import { Display, autoColor, elementName } from "./display";
import type { Change, ChangeKind } from "./api/types";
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
    const at = { date: "2026-10-05", start: "08:00" };
    const dropped = (...subjects: string[]): Change => ({ ...at, ...change("lesson-dropped", ...subjects) });
    const added = (...subjects: string[]): Change => ({ ...at, ...change("lesson-added", ...subjects) });
    const onlyMath = { filters: { mode: "only", subjects: ["MATH"] } };
    const hideRel = { subjects: { custom: { REL: { hidden: true } } } };

    it.each<[string, Record<string, unknown>, Change[], ChangeKind[]]>([
      ["tell that a hidden one replaces a shown one", onlyMath, [added("GEO"), dropped("MATH")], ["lesson-added", "lesson-dropped"]],
      ["do not mix up lessons at other times", onlyMath, [{ ...added("GEO"), start: "09:00" }, dropped("MATH")], ["lesson-dropped"]],
      ["tell a new one that is shown only once", onlyMath, [added("GEO"), added("MATH", "ART"), dropped("MATH")], ["lesson-added", "lesson-dropped"]],
      ["stay quiet about a lesson that was hidden before as well", hideRel, [added("REL", "GEO"), dropped("REL", "ETH")], []],
      ["tell that a longer event replaces a shown one", onlyMath, [{ ...added(), end: "10:50" }, { ...dropped("MATH"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped"]],
      ["tell it also when a parallel lesson gets an info text", hideRel, [added("REL"), added("ENG"), dropped("ENG"), dropped("MATH")], ["lesson-added", "lesson-added", "lesson-dropped", "lesson-dropped"]],
      ["stay quiet when the shown one is only cancelled with an info text", { ...hideRel, filters: { hideCancelled: true } }, [added("REL"), { ...added("MATH"), cancelled: true }, dropped("MATH")], []],
      ["do not mix up days", onlyMath, [{ ...added("GEO"), date: "2026-10-06" }, dropped("MATH")], ["lesson-dropped"]],
      ["stay quiet about a cancelled replacement", { filters: { ...onlyMath.filters, hideCancelled: true } }, [{ ...added("GEO"), cancelled: true }, dropped("MATH")], ["lesson-dropped"]],
      ["tell that a hidden lesson grows over a shown one", hideRel, [{ ...added("REL"), end: "09:45" }, dropped("MATH"), { ...dropped("REL"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped"]],
      ["tell that an event starts earlier and takes a shown one", onlyMath, [{ ...added(), end: "12:00" }, dropped("MATH"), { ...dropped(), start: "08:55", end: "12:00" }], ["lesson-added", "lesson-dropped"]],
      ["tell that an event replaces a shown one beside another event", onlyMath, [added(), dropped(), dropped("MATH")], ["lesson-added", "lesson-dropped"]],
      ["tell that the first half of a double lesson is replaced", hideRel, [{ ...added("REL"), end: "08:50" }, { ...dropped("MATH"), end: "09:45" }, { ...added("MATH"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["tell that a shown and a hidden one share the time of a double lesson", hideRel, [{ ...added("ENG"), end: "08:50" }, { ...dropped("MATH"), end: "09:45" }, { ...added("REL"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["tell that a shown one takes only a part of the time", hideRel, [{ ...added("REL"), end: "09:45" }, { ...dropped("MATH"), end: "09:45" }, { ...added("ENG"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["stay quiet when a shown one takes all of the time", hideRel, [{ ...added("REL"), end: "08:50" }, { ...dropped("MATH"), end: "08:50" }, { ...added("ENG"), end: "09:45" }], ["lesson-dropped", "lesson-added"]],
      ["stay quiet when a hidden lesson disappears that was not shown as cancelled", { ...hideRel, filters: { hideCancelled: true } }, [added("REL"), { ...dropped("MATH"), cancelled: true }], []],
      ["stay quiet about an info text for the hidden one", hideRel, [added("REL"), dropped("REL"), dropped("MATH")], ["lesson-dropped"]],
      ["stay quiet about a hidden one later on the day", onlyMath, [{ ...added("GEO"), start: "09:00", end: "09:50" }, { ...dropped("MATH"), end: "08:50" }], ["lesson-dropped"]],
      ["stay quiet about a hidden one earlier on the day", onlyMath, [{ ...added("GEO"), end: "08:50" }, { ...dropped("MATH"), start: "09:00", end: "09:50" }], ["lesson-dropped"]],
      ["know a lesson by its subjects in any order", hideRel, [added("REL", "ETH"), dropped("ETH", "REL"), dropped("MATH")], ["lesson-dropped"]],
      ["know a lesson that no longer names its former subject", onlyMath, [added("GEO"), { ...dropped(), subjects: [{ short: "GEO" }, { short: "ART", status: "REMOVED" }] }, dropped("MATH")], ["lesson-dropped"]],
      ["tell it although a shown one comes on another day", hideRel, [added("REL"), dropped("MATH"), { ...added("ENG"), date: "2026-10-06" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["tell that a hidden lesson with a new info text grows over a shown one", hideRel, [{ ...added("REL"), end: "09:45" }, { ...dropped("REL"), end: "08:50" }, { ...dropped("MATH"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped"]],
      ["tell that a hidden one takes the second half of a double lesson with a new info text", hideRel, [{ ...added("MATH"), end: "08:50" }, { ...dropped("MATH"), end: "09:45" }, { ...added("REL"), start: "08:55", end: "09:45" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["tell it although the shown subject comes on another day", hideRel, [added("REL"), dropped("MATH"), { ...added("MATH"), date: "2026-10-06" }], ["lesson-added", "lesson-dropped", "lesson-added"]],
      ["tell it although another one comes that is hidden as cancelled", { ...hideRel, filters: { hideCancelled: true } }, [added("REL"), { ...added("ENG"), cancelled: true }, dropped("MATH")], ["lesson-added", "lesson-dropped"]],
      ["stay quiet when a shown one takes the time of the later one", hideRel, [{ ...added("REL"), end: "09:45" }, { ...dropped("MATH"), start: "08:55", end: "09:45" }, { ...added("ENG"), start: "08:55", end: "09:45" }], ["lesson-dropped", "lesson-added"]],
      ["stay quiet when a shown one takes the time of the shorter one", hideRel, [{ ...added("REL"), end: "09:45" }, { ...dropped("MATH"), end: "08:50" }, { ...added("ENG"), end: "08:50" }], ["lesson-dropped", "lesson-added"]],
      ["tell that a hidden one replaces one of two parallel lessons", hideRel, [added("REL"), added("GEO"), dropped("MATH"), dropped("ENG")], ["lesson-added", "lesson-added", "lesson-dropped", "lesson-dropped"]],
      ["tell that a hidden one takes the second half of a double lesson", hideRel, [{ ...dropped("MATH"), start: "08:45", end: "09:40" }, { ...added("REL"), start: "08:55", end: "09:40" }], ["lesson-dropped", "lesson-added"]],
      ["tell that a hidden one replaces one of two parallel lessons of the same subject", hideRel, [added("MATH"), added("REL"), dropped("MATH"), dropped("MATH")], ["lesson-added", "lesson-added", "lesson-dropped", "lesson-dropped"]],
      ["count a second shown one of the same subject as new", hideRel, [added("ENG"), added("ENG"), added("REL"), dropped("ENG"), dropped("MATH")], ["lesson-added", "lesson-added", "lesson-dropped", "lesson-dropped"]],
      ["stay quiet about later changes of the hidden one", hideRel, [{ ...at, kind: "room-change", subjects: [{ short: "REL", replaces: "MATH" }] }], []],
    ])("%s", async (_, settings, changes, want) => {
      expect((await display(settings)).visibleChanges(changes).map((c) => c.kind)).toEqual(want);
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
