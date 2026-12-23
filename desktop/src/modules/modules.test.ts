import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupModules } from "@/core/bootstrap";
import { allCommands, bindingKey } from "@/core/commands";
import { Scope } from "@/core/reactive";
import { collectSections, registerDefaults } from "@/core/schema";
import { patchFor } from "@/core/settings";
import { settle, testContext } from "@/test/ctx";
import { snapshot } from "@/test/fixtures";
import appearance from "./appearance";
import datasource from "./datasource";
import general from "./general";
import { modules } from "./index";
import status from "./status";

window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

function mergeDeep(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? mergeDeep(out[k], v) : v;
  return out;
}

describe("module list", () => {
  it("has unique ids, routes and setting keys", async () => {
    const ctx = await testContext(snapshot(), modules);
    expect(() => registerDefaults(ctx)).not.toThrow(); // no key is declared by two modules
    const paths = modules.flatMap((m) => (m.route ? [m.route.path] : []));
    expect(new Set(paths).size).toBe(paths.length);
    expect(collectSections(ctx).length).toBeGreaterThan(5);
  });
});

describe("settings of a wrong type", () => {
  beforeAll(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  it.each([5, "MATH", true, null, [], [null], [5], {}, { MATH: 5 }, { MATH: { name: 5 } }].map((v) => [JSON.stringify(v), v]))("%s everywhere breaks no page", async (_, value) => {
    const probe = await testContext(snapshot(), modules);
    const keys = [
      ...collectSections(probe).flatMap((s) => s.fields.map((f) => f.key)),
      ...allCommands(probe).map((c) => bindingKey(c.id)),
      "state.homework.done", "state.messages.read", "state.notifications.history", "state.lastPage",
    ];
    const doc = keys.reduce<Record<string, unknown>>((d, key) => mergeDeep(d, patchFor(key, value)), {});

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = await testContext(snapshot({ homework: [{ id: "1", date: "2026-10-05", dueDate: "2026-10-07", text: "Read", completed: false, subjects: [{ short: "MATH" }], teachers: [], attachments: [] }] }), modules, doc);
    const off = setupModules(ctx);
    const scope = new Scope();
    for (const m of modules) {
      if (!m.route) continue;
      const page = m.route.render(ctx, scope, new URLSearchParams({ date: "2026-10-07" }));
      await ctx.data.loadOverview();
      await settle();
      expect(page.textContent, m.id).not.toMatch(/failed/);
    }
    expect(error).not.toHaveBeenCalled();
    scope.dispose();
    off();
  }, 30_000);
});

describe("misfits", () => {
  it("name a group that is no object", async () => {
    const ctx = await testContext(snapshot(), modules);
    expect(ctx.settings.misfits({ ui: { startPage: "/nowhere" } })).toEqual(["ui.startPage"]);
    expect(ctx.settings.misfits({ filters: "MATH", ui: { theme: "dark" }, backend: { cli: null } }).sort()).toEqual(["filters", "ui.theme"]);
  });
});

describe("notification history", () => {
  it("skips entries it cannot read", async () => {
    const change = { kind: "cancelled", subject: "MATH" };
    const history = [null, 5, { at: "x" }, { at: "x", change: { kind: "nonsense" } }, { at: "x", change: { ...change, subject: 5 } }, { at: "x", change }];
    const ctx = await testContext(snapshot(), modules, { state: { notifications: { history } } });
    const widget = modules.flatMap((m) => m.widgets ?? []).find((w) => w.id === "recent-changes")!;
    const el = widget.render(ctx, new Scope());
    await ctx.data.loadOverview();
    expect(el.querySelectorAll(".list-row")).toHaveLength(1);
    expect(el.textContent).toContain("MATH is cancelled");
  });
});

describe("datasource", () => {
  it("shows CLI options only when the CLI is the source", async () => {
    const ctx = await testContext(snapshot(), [datasource]);
    const binary = datasource.settings![0].fields.find((f) => f.key === "backend.cli.binary")!;
    const latency = datasource.settings![0].fields.find((f) => f.key === "backend.sample.latencyMs")!;
    expect(binary.visibleIf!(ctx.settings)).toBe(false);
    expect(latency.visibleIf!(ctx.settings)).toBe(true);
    ctx.settings.set("backend.provider", "cli");
    expect(binary.visibleIf!(ctx.settings)).toBe(true);
    expect(latency.visibleIf!(ctx.settings)).toBe(false);
  });

  it("mirrors the backend defaults", async () => {
    const ctx = await testContext(snapshot(), [datasource]);
    expect([ctx.settings.get("backend.provider"), ctx.settings.get("backend.refreshMinutes"), ctx.settings.get("backend.cli.maxAge")]).toEqual(["sample", 10, "5m"]);
  });
});

describe("general", () => {
  it("checks for updates unless the user switches it off", async () => {
    const ctx = await testContext(snapshot(), [general]);
    expect(ctx.settings.get("updates.check")).toBe(true);
    const field = general.settings![0].fields.find((f) => f.key === "updates.check")!;
    expect(field.type).toBe("toggle");
    expect(field.description).toContain("until you press it");
  });

  it("opens the start page and can remember the last page", async () => {
    history.replaceState(null, "", "#");
    const ctx = await testContext(snapshot(), [general, status], { ui: { startPage: "/status", rememberLastPage: true } });
    const off = general.setup!(ctx) as () => void;
    await new Promise((r) => window.addEventListener("hashchange", r, { once: true }));
    expect(location.hash).toBe("#/status");
    expect(ctx.settings.get("state.lastPage")).toBe("/status");
    off();
  });
});

describe("appearance", () => {
  it("applies the theme live", async () => {
    const ctx = await testContext(snapshot(), [appearance], { ui: { theme: { mode: "dark", accent: "#ff0000" } } });
    const off = appearance.setup!(ctx) as () => void;
    const root = document.documentElement;
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.style.getPropertyValue("--accent")).toBe("#ff0000");
    ctx.settings.set("ui.theme.customCss", ".x{}");
    expect(document.getElementById("user-css")?.textContent).toBe(".x{}");
    ctx.settings.set("ui.theme.mode", "light");
    expect(root.getAttribute("data-theme")).toBe("light");
    off();
  });

  it("applies presets", async () => {
    const ctx = await testContext(snapshot(), [appearance]);
    const field = appearance.settings![0].fields.find((f) => f.type === "custom")!;
    if (field.type !== "custom") throw new Error();
    const el = field.render(ctx, new Scope());
    (el.querySelector('[data-preset="nord"]') as HTMLButtonElement).click();
    expect(ctx.settings.get("ui.theme.palette")).toBe("nord");
    expect(ctx.settings.get("ui.theme.status.cancelled")).toBe("#bf616a");
  });
});

describe("status", () => {
  it("shows provider and window", async () => {
    const ctx = await testContext(snapshot(), [status]);
    await ctx.data.loadOverview();
    const el = status.route!.render(ctx, new Scope(), new URLSearchParams());
    await settle();
    expect(el.textContent).toContain("Sample data");
    expect(el.textContent).toContain(`${ctx.i18n.date("2026-10-05")} – ${ctx.i18n.date("2026-10-11")}`);
  });
});
