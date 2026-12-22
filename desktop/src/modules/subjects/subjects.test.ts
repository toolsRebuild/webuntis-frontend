import { describe, expect, it, vi } from "vitest";
import { Scope } from "@/core/reactive";
import { mergePatch, settle, testContext } from "@/test/ctx";
import { lesson, snapshot } from "@/test/fixtures";
import timetable from "@/modules/timetable";
import subjects from "./index";
import { subjectEditor, toHex } from "./editor";

describe("subject editor", () => {
  it("takes an override with only empty fields as empty", async () => {
    const snap = snapshot({ lessons: [lesson("2026-10-05", "08:00", "08:50", "D.LK")] });
    const ctx = await testContext(snap, [subjects], { subjects: { custom: { "D.LK": { name: "German", emoji: "", hidden: false } } } });
    await ctx.data.loadOverview();
    const name = subjectEditor(ctx, new Scope()).querySelector<HTMLInputElement>("input.input")!;
    name.value = "";
    name.dispatchEvent(new Event("change"));
    expect(ctx.settings.get("subjects.custom")).toEqual({});
  });

  it("shows the stored emoji and hide, and nothing after a reset", async () => {
    const snap = snapshot({ lessons: [lesson("2026-10-05", "08:00", "08:50", "D.LK")] });
    const ctx = await testContext(snap, [subjects], { subjects: { custom: { "D.LK": { name: "German", emoji: "x", hidden: true } } } });
    await ctx.data.loadOverview();
    const el = subjectEditor(ctx, new Scope());
    const shown = () => [...el.querySelectorAll<HTMLInputElement>("input.input, .switch")].map((i) => (i.type === "checkbox" ? i.checked : i.value));
    expect(shown()).toEqual(["German", "x", true]);
    el.querySelector<HTMLButtonElement>(".icon-btn")!.click();
    expect(shown()).toEqual(["", "", false]);
  });

  it("lists subjects from the data and stores overrides", async () => {
    const ctx = await testContext(snapshot(), [subjects]);
    await ctx.data.loadOverview();
    const el = subjectEditor(ctx, new Scope());
    expect([...el.querySelectorAll<HTMLElement>(".subject-row")].map((r) => r.dataset.code)).toEqual(["ART", "CS", "ENG", "GEO", "MATH"]);

    const row = el.querySelector('[data-code="MATH"]')!;
    const [name, , emoji] = row.querySelectorAll<HTMLInputElement>("input.input, input.color");
    name.value = "Maths";
    name.dispatchEvent(new Event("change"));
    emoji.value = "📐";
    emoji.dispatchEvent(new Event("change"));
    const hide = row.querySelector<HTMLInputElement>(".switch")!;
    hide.checked = true;
    hide.dispatchEvent(new Event("change"));
    expect(ctx.settings.get("subjects.custom")).toEqual({ MATH: { name: "Maths", emoji: "📐", hidden: true } });

    hide.checked = false;
    hide.dispatchEvent(new Event("change"));
    expect(ctx.settings.get("subjects.custom.MATH")).toEqual({ name: "Maths", emoji: "📐" });
    (row.querySelector(".icon-btn") as HTMLButtonElement).click();
    expect(ctx.settings.get("subjects.custom")).toEqual({});
  });

  it("stores a code with a dot as one key, and only what is still set", async () => {
    const start = { subjects: { custom: { D: { name: "German" } } } };
    const snap = snapshot({ lessons: ["D", "D.LK"].map((code) => lesson("2026-10-05", "08:00", "08:50", code)) });
    const ctx = await testContext(snap, [subjects], start);
    let stored: Record<string, unknown> = start;
    vi.mocked(ctx.api.patchSettings).mockImplementation(async (patch) => (stored = mergePatch(stored, patch)));
    await ctx.data.loadOverview();
    const el = subjectEditor(ctx, new Scope());
    const row = () => el.querySelector('[data-code="D.LK"]')!;
    const custom = async () => {
      await ctx.settings.flush();
      expect(ctx.settings.document.get()).toEqual(stored); // the app and untisd agree
      return (stored.subjects as { custom: unknown }).custom;
    };

    const name = row().querySelector<HTMLInputElement>("input.input")!;
    name.value = "Advanced German";
    name.dispatchEvent(new Event("change"));
    const hide = (on: boolean) => {
      const box = row().querySelector<HTMLInputElement>(".switch")!;
      box.checked = on;
      box.dispatchEvent(new Event("change"));
    };
    hide(true);
    expect(await custom()).toEqual({ D: { name: "German" }, "D.LK": { name: "Advanced German", hidden: true } });
    expect(ctx.display.subject(snap.lessons[1])).toBe("Advanced German");
    expect(ctx.display.visibleLessons(snap.lessons)).toEqual([snap.lessons[0]]);

    hide(false);
    expect(await custom()).toEqual({ D: { name: "German" }, "D.LK": { name: "Advanced German" } });
    const color = row().querySelector<HTMLInputElement>(".color")!;
    color.value = "#ff0000";
    color.dispatchEvent(new Event("input"));
    expect(await custom()).toEqual({ D: { name: "German" }, "D.LK": { name: "Advanced German", color: "#ff0000" } });

    // the editor shows what is stored
    const again = subjectEditor(ctx, new Scope()).querySelector('[data-code="D.LK"]')!;
    expect([...again.querySelectorAll<HTMLInputElement>("input.input, input.color")].map((i) => i.value)).toEqual(["Advanced German", "#ff0000", ""]);

    row().querySelector<HTMLButtonElement>(".icon-btn")!.click();
    expect(await custom()).toEqual({ D: { name: "German" } });

    // clearing the last field leaves nothing behind
    const first = el.querySelector<HTMLInputElement>('[data-code="D"] input.input')!;
    first.value = "";
    first.dispatchEvent(new Event("change"));
    expect(await custom()).toEqual({});
  });

  it("converts auto colours for the colour picker", () => {
    expect(toHex("hsl(0 100% 50%)")).toBe("#ff0000");
    expect(toHex("#123456")).toBe("#123456");
  });
});

describe("filters in views", () => {
  it("the timetable redraws when a filter changes", async () => {
    const ctx = await testContext(snapshot(), [subjects, timetable]);
    const el = timetable.route!.render(ctx, new Scope(), new URLSearchParams({ date: "2026-10-07" }));
    await settle();
    const before = el.querySelectorAll(".tt-lesson").length;
    ctx.settings.set("filters.mode", "except");
    ctx.settings.set("filters.subjects", ["MATH"]);
    expect(el.querySelectorAll(".tt-lesson").length).toBe(before - 1);
    expect(el.textContent).not.toContain("MATH");
  });
});
