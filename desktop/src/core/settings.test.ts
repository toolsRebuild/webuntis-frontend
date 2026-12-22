import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./api/client";
import { SettingsStore, getPath, patchFor } from "./settings";

function fakeApi(initial: Record<string, unknown> = {}) {
  const patches: unknown[] = [];
  const api = {
    getSettings: vi.fn(async () => structuredClone(initial)),
    patchSettings: vi.fn(async (p: unknown) => {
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

  it("ignores values of the wrong type, wherever they come from", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = fakeApi({ keys: { a: 5 }, list: "MATH", state: { done: 5, read: ["1"] } });
    api.replaceSettings = vi.fn(async (doc) => doc);
    const s = new SettingsStore(api);
    s.registerDefault("list", []);
    await s.load();
    expect(s.get("list")).toEqual([]);
    expect(s.isSet("list")).toBe(false);

    s.registerDefault("keys.a", "mod+a"); // the shortcuts are registered after loading
    expect(s.get("keys.a")).toBe("mod+a");
    await s.replace({ list: 5 });
    expect(s.get("list")).toEqual([]);

    await s.load();
    expect(s.get("state.done", [])).toEqual([]); // no schema: the fallback decides
    expect(s.get("state.read", [])).toEqual(["1"]);
    expect(s.get("state.done")).toBe(5);
    warn.mockRestore();
  });
});
