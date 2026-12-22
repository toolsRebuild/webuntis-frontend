import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "./app";
import { ModuleRegistry, defineModule } from "./module";
import { collectSections, matches, registerDefaults, type Field, type SettingsSection } from "./schema";
import { SettingsStore } from "./settings";
import type { ApiClient } from "./api/client";

const field: Field = { key: "ui.theme.accent", type: "color", label: "Accent colour", default: "#4f46e5", keywords: ["highlight"] };
const section: SettingsSection = { id: "theme", title: "Appearance", fields: [field] };

function ctxWith(...sections: SettingsSection[][]): AppContext {
  const modules = new ModuleRegistry();
  sections.forEach((settings, i) => modules.register(defineModule({ id: `m${i}`, title: `M${i}`, icon: "info", settings })));
  return { modules, settings: new SettingsStore({} as ApiClient) } as unknown as AppContext;
}

describe("matches", () => {
  it("searches label, section, key and keywords, all words required", () => {
    expect(matches(field, section, "")).toBe(true);
    expect(matches(field, section, "ACCENT")).toBe(true);
    expect(matches(field, section, "appearance highlight")).toBe(true);
    expect(matches(field, section, "theme.accent")).toBe(true);
    expect(matches(field, section, "accent font")).toBe(false);
  });
});

describe("registerDefaults", () => {
  it("makes schema defaults the fallback of the store", () => {
    const ctx = ctxWith([section]);
    registerDefaults(ctx);
    expect(ctx.settings.get("ui.theme.accent")).toBe("#4f46e5");
  });

  it("leaves out stored values that do not fit their field", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    const fields: Field[] = [
      { key: "x.toggle", type: "toggle", label: "", default: true },
      { key: "x.number", type: "number", label: "", default: 5 },
      { key: "x.select", type: "select", label: "", default: "a", options },
      { key: "x.late", type: "select", label: "", default: "a", options: () => options },
      { key: "x.text", type: "text", label: "", default: "t" },
      { key: "x.list", type: "list", label: "", default: ["l"] },
      { key: "x.map", type: "custom", label: "", default: {}, render: () => document.createElement("div") },
      { key: "x.any", type: "custom", label: "", default: null, render: () => document.createElement("div") },
      { key: "x.even", type: "custom", label: "", default: 2, render: () => document.createElement("div"), check: (v) => Number(v) % 2 === 0 },
    ];
    const read = async (x: Record<string, unknown>) => {
      const ctx = ctxWith([{ ...section, fields }]);
      const settings = new SettingsStore({ getSettings: async () => ({ x }) } as unknown as ApiClient);
      registerDefaults({ ...ctx, settings });
      await settings.load();
      return Object.fromEntries(fields.map((f) => [f.key.slice(2), settings.get(f.key)]));
    };
    const defaults = { toggle: true, number: 5, select: "a", late: "a", text: "t", list: ["l"], map: {}, any: null, even: 2 };
    expect(await read({ toggle: "no", number: "50", select: "c", late: "other", text: 5, list: "MATH", map: [], even: 3 })).toEqual(defaults);
    expect(await read({ list: ["MATH", 5], select: null, map: null })).toEqual(defaults);

    warn.mockClear();
    const good = { toggle: false, number: 0, select: "b", late: "b", text: "", list: [], map: { k: 1 }, any: 7, even: 4 };
    expect(await read(good)).toEqual(good);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rejects duplicate keys across modules", () => {
    expect(() => registerDefaults(ctxWith([section], [section]))).toThrow(/declared twice/);
  });

  it("sorts sections by order", () => {
    const a = { id: "a", title: "A", order: 50, fields: [] };
    const b = { id: "b", title: "B", order: 10, fields: [] };
    expect(collectSections(ctxWith([a], [b])).map((s) => s.id)).toEqual(["b", "a"]);
  });
});
