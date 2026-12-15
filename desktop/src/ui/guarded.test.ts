import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Homework, Snapshot } from "@/core/api/types";
import { addDays, today } from "@/core/dates";
import { h } from "@/core/dom";
import { Scope } from "@/core/reactive";
import absences from "@/modules/absences";
import { live } from "@/modules/dashboard/widgets";
import exams from "@/modules/exams";
import holidays from "@/modules/holidays";
import homework from "@/modules/homework";
import messages from "@/modules/messages";
import { testContext } from "@/test/ctx";
import { snapshot } from "@/test/fixtures";

const broken = { homework: null } as unknown as Partial<Snapshot>;
const work: Homework = { id: "1", date: today(), dueDate: addDays(today(), 1), text: "Read", completed: false, subjects: [], teachers: [], attachments: [] };

describe("a render that fails after the first one", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it("shows the error in that widget only, until it works again", async () => {
    const ctx = await testContext(snapshot(), []);
    let fail = true;
    const bad = live(ctx, new Scope(), () => {
      if (fail) throw new Error("boom");
      return h("p", null, "fine");
    });
    const good = live(ctx, new Scope(), (snap) => h("p", null, `${snap.lessons.length} lessons`));
    await ctx.data.loadOverview();
    expect(bad.textContent).toBe("Widget failed: boom");
    expect(good.textContent).toBe("6 lessons");
    expect(ctx.data.error.get()).toBeNull();

    fail = false;
    ctx.settings.set("ui.x", 1);
    expect(bad.textContent).toBe("fine");
  });

  it("replaces the skeleton of a page, until it works again", async () => {
    const ctx = await testContext(snapshot(broken), [homework]);
    const el = homework.route!.render(ctx, new Scope(), new URLSearchParams());
    expect(el.querySelector(".skeleton")).not.toBeNull();
    await ctx.data.loadOverview();
    expect(el.textContent).toMatch(/^This view failed to render: ./);

    vi.mocked(ctx.api.overview).mockResolvedValue(snapshot({ homework: [work] }));
    await ctx.data.loadOverview();
    expect(el.querySelectorAll(".list-row")).toHaveLength(1);
  });

  it.each([absences, exams, holidays, homework, messages])("shows up on the page $id", async (mod) => {
    const ctx = await testContext(snapshot({ [mod.id]: null } as unknown as Partial<Snapshot>), [mod]);
    const el = mod.route!.render(ctx, new Scope(), new URLSearchParams());
    await ctx.data.loadOverview();
    expect(el.textContent).toMatch(/^This view failed to render: ./);
  });

  it("is not caused by a missing date", async () => {
    const ctx = await testContext(snapshot({ homework: [{ ...work, date: "", dueDate: "" }] }), [homework]);
    const els = [homework.route!.render(ctx, new Scope(), new URLSearchParams()), homework.widgets![0].render(ctx, new Scope())];
    await ctx.data.loadOverview();
    for (const el of els) expect(el.querySelectorAll(".list-row")).toHaveLength(1);
    expect(ctx.data.error.get()).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });
});
