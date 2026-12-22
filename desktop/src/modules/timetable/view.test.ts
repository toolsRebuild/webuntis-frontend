import { describe, expect, it } from "vitest";
import { today } from "@/core/dates";
import { Scope } from "@/core/reactive";
import { settle, testContext } from "@/test/ctx";
import { lesson, snapshot } from "@/test/fixtures";
import timetable from "./index";

async function render(settings: Record<string, unknown> = {}) {
  const ctx = await testContext(snapshot(), [timetable], settings);
  const el = timetable.route!.render(ctx, new Scope(), new URLSearchParams({ date: "2026-10-07" }));
  await settle();
  return el;
}

describe("timetable view", () => {
  it("renders a working week with merged double lessons and parallel groups", async () => {
    const el = await render();
    expect(el.querySelectorAll(".tt-day")).toHaveLength(5);
    const cells = [...el.querySelectorAll<HTMLElement>(".tt-lesson")];
    expect(cells).toHaveLength(5); // the MATH double lesson is one cell
    const cs = cells.find((c) => c.textContent?.includes("CS"))!;
    expect(cs.style.width).toBe("calc(50% - 4px)");
    expect(el.querySelector(".st-cancelled")?.classList.contains("struck")).toBe(true);
    expect(el.querySelector(".st-exam .tt-badge")?.textContent).toBe("Exam");
  });

  it("follows a date change in the URL", async () => {
    history.replaceState(null, "", "#/timetable");
    const ctx = await testContext(snapshot(), [timetable]);
    const el = timetable.route!.render(ctx, new Scope(), new URLSearchParams({ date: "2026-10-07" }));
    await settle();
    const input = el.querySelector<HTMLInputElement>("input[type=date]")!;
    expect(input.value).toBe("2026-10-07");

    // history navigation changes the params without going through the toolbar
    ctx.router.setParams({ date: "2026-10-14" });
    await settle();
    expect(input.value).toBe("2026-10-14");
  });

  it("falls back to today for an invalid date or mode in the URL", async () => {
    history.replaceState(null, "", "#/timetable");
    const ctx = await testContext(snapshot(), [timetable]);
    const el = timetable.route!.render(ctx, new Scope(), new URLSearchParams({ date: "x", mode: "month" }));
    await settle();
    expect(el.querySelector<HTMLInputElement>("input[type=date]")!.value).toBe(today());
    expect(el.querySelectorAll(".tt-day").length).toBeGreaterThan(0);

    ctx.router.setParams({ date: "2026-1" });
    await settle();
    expect(el.querySelector<HTMLInputElement>("input[type=date]")!.value).toBe(today());
  });

  it("leaves out lessons before the first and after the last period shown", async () => {
    const subjects = (el: HTMLElement) => [...el.querySelectorAll(".tt-lesson")].map((c) => c.querySelector(".tt-subject")!.textContent);
    // MATH starts in period 1 and goes on in period 2
    expect(subjects(await render({ timetable: { firstPeriod: 2 } }))).toEqual(["MATH", "CS", "ART", "ENG"]);
    expect(subjects(await render({ timetable: { firstPeriod: 2, lastPeriod: 2 } }))).toEqual(["MATH", "CS", "ART"]);
    // the time scale has room for every lesson and ignores the periods
    expect(subjects(await render({ timetable: { layout: "proportional", firstPeriod: 2 } }))).toHaveLength(5);
  });

  it("says when all lessons are in hidden periods", async () => {
    const day = async (settings: Record<string, unknown>, over = {}) => {
      const snap = snapshot({ lessons: [lesson("2026-10-07", "08:00", "08:50", "MATH")], ...over });
      const ctx = await testContext(snap, [timetable], { timetable: settings });
      const el = timetable.route!.render(ctx, new Scope(), new URLSearchParams({ date: "2026-10-07", mode: "day" }));
      await settle();
      return el;
    };
    expect((await day({ firstPeriod: 2 })).textContent).toContain("All lessons are outside of the periods shown.");
    expect((await day({}, { lessons: [] })).textContent).toContain("No lessons in this period.");
    // cancelled lessons are hidden for another reason
    const cancelled = lesson("2026-10-07", "08:00", "08:50", "MATH", { status: "cancelled", cancelled: true });
    expect((await day({ hideCancelled: true }, { lessons: [cancelled] })).textContent).toContain("No lessons in this period.");
    const holidays = [{ id: "1", name: "Made-up day", start: "2026-10-07", end: "2026-10-07" }];
    const both = (await day({ firstPeriod: 2 }, { holidays })).textContent;
    expect(both).toContain("All lessons are outside of the periods shown.");
    expect(both).toContain("Made-up day");
    expect((await day({}, { holidays, lessons: [] })).textContent).toContain("Made-up day");
    expect((await day({ hideCancelled: true }, { holidays, lessons: [cancelled] })).textContent).toContain("Made-up day");
    // a school without a time grid has no fixed periods to hide
    const lessons = [lesson("2026-10-07", "08:00", "08:50", "MATH"), lesson("2026-10-07", "10:00", "10:50", "CS")];
    for (const limit of [{ firstPeriod: 2 }, { lastPeriod: 1 }]) {
      expect((await day(limit, { timeGrid: [], lessons })).querySelectorAll(".tt-lesson")).toHaveLength(2);
    }
    // a hidden lesson on a day that is not on the page
    const saturday = [lesson("2026-10-10", "08:00", "08:50", "MATH")];
    expect((await day({ firstPeriod: 2 }, { lessons: saturday })).textContent).toContain("No lessons in this period.");
  });

  it("follows the settings", async () => {
    const el = await render({ timetable: { hideCancelled: true, mergeAdjacent: false, weekends: "always", showTeacher: false } });
    expect(el.querySelectorAll(".tt-day")).toHaveLength(7);
    expect(el.querySelectorAll(".tt-lesson")).toHaveLength(5);
    expect(el.textContent).not.toContain("AMB");
  });
});
