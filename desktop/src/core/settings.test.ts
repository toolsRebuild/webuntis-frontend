import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./api/client";
import { SettingsStore, getPath, patchFor } from "./settings";
import { mergePatch } from "@/test/ctx";

function fakeApi(initial: Record<string, unknown> = {}) {
  const patches: Record<string, unknown>[] = [];
  const api = {
    getSettings: vi.fn(async () => structuredClone(initial)),
    patchSettings: vi.fn(async (p: Record<string, unknown>) => {
      patches.push(p);
      return {};
    }),
  } as unknown as ApiClient;
  return { api, patches };
}

describe("path helpers", () => {
  it("reads nested values", () => {
    expect(getPath({ a: { b: 1 } }, "a.b")).toBe(1);
    expect(getPath({ a: 1 }, "a.b")).toBeUndefined();
  });
  it("builds merge patches", () => {
    expect(patchFor("a.b.c", 1)).toEqual({ a: { b: { c: 1 } } });
  });
  it("takes a list of keys as it is", () => {
    expect(getPath({ a: { "D.LK": 1 } }, ["a", "D.LK"])).toBe(1);
    expect(patchFor(["a", "D.LK"], 1)).toEqual({ a: { "D.LK": 1 } });
  });
});

describe("SettingsStore", () => {
  it("falls back to registered defaults", async () => {
    const { api } = fakeApi({ ui: { theme: "dark" } });
    const s = new SettingsStore(api);
    await s.load();
    s.registerDefault("ui.density", "cozy");
    expect(s.get("ui.theme")).toBe("dark");
    expect(s.get("ui.density")).toBe("cozy");
    expect(s.isSet("ui.density")).toBe(false);
  });

  it("applies writes locally and batches them into one patch", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({ ui: { theme: "dark", accent: "#000" } });
    const s = new SettingsStore(api);
    await s.load();
    const seen = vi.fn();
    s.watch("ui.theme", seen);
    s.set("ui.theme", "light");
    s.reset("ui.accent");
    expect(s.get("ui.theme")).toBe("light");
    expect(s.isSet("ui.accent")).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(patches).toEqual([{ ui: { theme: "light", accent: null } }]);
    expect(seen.mock.calls).toEqual([["dark"], ["light"]]);
    vi.useRealTimers();
  });

  it("keeps away from what every object inherits", async () => {
    const { api } = fakeApi({ a: {} });
    const s = new SettingsStore(api);
    await s.load();
    expect(s.get("a.constructor.name", "none")).toBe("none");
    for (const key of ["__proto__", "constructor", "prototype"]) s.set(["a", key, "polluted"], true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect(s.get("a.constructor.polluted")).toBe(true); // an ordinary key here
  });

  it.each([
    ["the whole map", "map", { MATH: { emoji: "x", name: "Maths" } }],
    ["one entry", "map.MATH", { MATH: { emoji: "x", name: "Maths" }, ENG: { hidden: true } }],
  ])("does not bring back what was reset right before an edit: %s", async (_, path, want) => {
    const start = { map: { MATH: { name: "Mathe", hidden: true }, ENG: { hidden: true } } };
    const { api, patches } = fakeApi(start);
    const s = new SettingsStore(api);
    await s.load();
    s.reset(path);
    s.set("map.MATH.emoji", "x");
    s.set("map.MATH.name", "Maths");
    await s.flush();
    expect(patches).toHaveLength(2);
    expect(patches.reduce<Record<string, unknown>>(mergePatch, start)).toEqual({ map: want });
    expect(s.document.get()).toEqual({ map: want });
  });
});
