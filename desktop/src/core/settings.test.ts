import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "./api/client";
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
    await s.reload();
    expect(s.get("list")).toEqual([]);
    expect(s.get("state.done", [])).toEqual([]); // no schema: the fallback decides
    expect(s.get("state.read", [])).toEqual(["1"]);
    expect(s.get("state.done")).toBe(5);
    warn.mockRestore();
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

  it("keeps saving after a failed save, the failed change first", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({});
    const patch = vi.mocked(api.patchSettings);
    patch.mockRejectedValueOnce(new Error("backend restarting"));
    const s = new SettingsStore(api);
    await s.load();

    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(300); // the first PATCH fails
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patches).toEqual([]);

    s.set("b", 2); // a later change still reaches the backend, after the failed one
    await vi.advanceTimersByTimeAsync(300);
    expect(patches).toEqual([{ a: 1 }, { b: 2 }]);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(patch).toHaveBeenCalledTimes(3); // nothing is sent twice
    vi.useRealTimers();
  });

  it("sends a failed change again on its own, with growing pauses, and reports it once", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({});
    const patch = vi.mocked(api.patchSettings);
    patch.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("still down"));
    const s = new SettingsStore(api);
    const failing = vi.fn();
    s.failing.subscribe(failing);
    await s.load();

    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(300); // attempt 1 fails, the next one is 2 s later
    await vi.advanceTimersByTimeAsync(1_000);
    expect(patch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_500); // attempt 2 fails, the next one is 4 s later
    expect(patch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(patch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_500); // attempt 3 works
    expect(patches).toEqual([{ a: 1 }]);
    expect(failing.mock.calls).toEqual([[null], ["down"], ["still down"], [null]]);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(patch).toHaveBeenCalledTimes(3); // saved: no more attempts
    vi.useRealTimers();
  });

  it("does not wait longer because of many edits", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({});
    let down = true;
    vi.mocked(api.patchSettings).mockImplementation(async (p) => {
      if (down) throw new ApiError("network", "down");
      patches.push(p);
      return {};
    });
    const s = new SettingsStore(api);
    await s.load();
    for (let i = 1; i <= 6; i++) { // six edits in three seconds
      s.set("a", i);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(s.get("a")).toBe(6);
    down = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(patches).toEqual([1, 2, 3, 4, 5, 6].map((a) => ({ a })));
    vi.useRealTimers();
  });

  it("never waits longer than a minute, and starts again after a success", async () => {
    vi.useFakeTimers();
    const { api } = fakeApi({});
    const patch = vi.mocked(api.patchSettings).mockRejectedValue(new ApiError("internal", "no space left on device", 500));
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(180_000);
    const before = patch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(180_000);
    expect(patch.mock.calls.length - before).toBe(3);

    patch.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("down")).mockResolvedValue({});
    await vi.advanceTimersByTimeAsync(60_000);
    const saved = patch.mock.calls.length;
    s.set("a", 2);
    await vi.advanceTimersByTimeAsync(2_300);
    expect(patch.mock.calls.length - saved).toBe(2);
    vi.useRealTimers();
  });

  it("starts with a short pause again once one of the waiting changes is saved", async () => {
    vi.useFakeTimers();
    const { api } = fakeApi({});
    const down = new Error("down");
    const patch = vi.mocked(api.patchSettings);
    for (let i = 0; i < 5; i++) patch.mockRejectedValueOnce(down);
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(300);
    s.set("b", 2);
    await vi.advanceTimersByTimeAsync(300 + 2_000 + 4_000 + 8_000); // five attempts, all for a
    expect(patch).toHaveBeenCalledTimes(5);
    patch.mockResolvedValueOnce({}).mockRejectedValueOnce(down).mockResolvedValue({});
    await vi.advanceTimersByTimeAsync(16_000); // a is saved, b fails
    expect(patch).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(patch).toHaveBeenCalledTimes(8);
    vi.useRealTimers();
  });

  it("never lets an older value overwrite a newer one after a failure", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({});
    const patch = vi.mocked(api.patchSettings);
    let fail!: () => void;
    // the first PATCH hangs and then fails; meanwhile the value changes again
    patch.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new Error("blip")))));
    const s = new SettingsStore(api);
    await s.load();

    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(300);
    s.set("a", 2);
    await vi.advanceTimersByTimeAsync(300); // waits behind the hanging PATCH
    expect(patch).toHaveBeenCalledTimes(1);
    fail();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(patches).toEqual([{ a: 1 }, { a: 2 }]); // in the order they were made
    vi.useRealTimers();
  });

  it("keeps a reset and a later edit apart when the reset could not be saved", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({ subj: { MATH: { name: "Mathe", hidden: true } } });
    vi.mocked(api.patchSettings).mockRejectedValueOnce(new Error("blip"));
    const s = new SettingsStore(api);
    await s.load();

    s.reset("subj.MATH");
    await vi.advanceTimersByTimeAsync(300); // fails
    s.set("subj.MATH.emoji", "x");
    await vi.advanceTimersByTimeAsync(300);
    // Merged into one patch ({MATH: {emoji}}) the reset would be gone and
    // the backend would keep name and hidden.
    expect(patches).toEqual([{ subj: { MATH: null } }, { subj: { MATH: { emoji: "x" } } }]);
    vi.useRealTimers();
  });

  it("rejects flush() when the save fails, and the next flush sends the change", async () => {
    const { api, patches } = fakeApi({});
    vi.mocked(api.patchSettings).mockRejectedValueOnce(new Error("disk full"));
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    await expect(s.flush()).rejects.toThrow("disk full");
    await s.flush();
    expect(patches).toEqual([{ a: 1 }]);
    await s.flush(); // nothing left: resolves without another request
    expect(api.patchSettings).toHaveBeenCalledTimes(2);
  });

  it("drops a change the backend refuses for good and keeps saving the others", async () => {
    vi.useFakeTimers();
    const { api, patches } = fakeApi({ css: "old" });
    const patch = vi.mocked(api.patchSettings);
    const tooLarge = new ApiError("bad-request", "request body too large", 400);
    patch.mockRejectedValueOnce(tooLarge);
    const s = new SettingsStore(api);
    s.onRefused = vi.fn();
    await s.load();

    s.set("css", "x".repeat(100));
    await vi.advanceTimersByTimeAsync(300); // refused
    expect(s.onRefused).toHaveBeenCalledWith("request body too large");
    expect(s.get("css")).toBe("old"); // shows what is stored, not what was refused

    s.set("b", 2);
    await vi.advanceTimersByTimeAsync(300);
    expect(patches).toEqual([{ b: 2 }]); // not held back by the refused change

    await vi.advanceTimersByTimeAsync(120_000);
    expect(patch).toHaveBeenCalledTimes(2); // and the refused one is not sent again
    vi.useRealTimers();
  });

  it("does not reload over changes that still wait to be sent", async () => {
    const { api } = fakeApi({});
    vi.mocked(api.patchSettings).mockRejectedValueOnce(new Error("down"));
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    await expect(s.flush()).rejects.toThrow("down");

    await s.reload(); // e.g. another window changed something meanwhile
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(s.get("a")).toBe(1);

    await s.flush(); // makes up for the reload
    expect(api.getSettings).toHaveBeenCalledTimes(2);
  });

  it("reloads what changed elsewhere once its own changes are saved", async () => {
    const { api } = fakeApi({ b: 1 });
    let answer!: () => void;
    vi.mocked(api.patchSettings).mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({}))));
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    const saving = s.flush();
    vi.mocked(api.getSettings).mockResolvedValue({ a: 1, b: 2 }); // another window
    await s.reload(); // must not hide a, which is on its way
    expect(s.document.get()).toEqual({ a: 1, b: 1 });
    answer();
    await saving;
    await vi.waitFor(() => expect(s.document.get()).toEqual({ a: 1, b: 2 }));
  });

  it("sends everything at once when the page goes away, and goes on if it does not", async () => {
    const { api, patches } = fakeApi({});
    let answer!: () => void;
    vi.mocked(api.patchSettings).mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({}))));
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    const saving = s.flush();
    s.set("b", 2);
    void s.flush(); // waits for the answer to a
    s.set("c", 3);
    s.sendAll();
    expect(patches).toEqual([{ b: 2 }, { c: 3 }]);
    s.set("d", 4);
    answer();
    await saving;
    await s.flush();
    expect(patches.at(-1)).toEqual({ c: 3, d: 4 });
  });

  it("tries again soon when something changes during a failing attempt", async () => {
    vi.useFakeTimers();
    const { api } = fakeApi({});
    const patch = vi.mocked(api.patchSettings).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 200)); // it takes a while to fail
      throw new ApiError("unauthorized", "wrong token", 401);
    });
    const s = new SettingsStore(api);
    await s.load();
    s.set("a", 1);
    await vi.advanceTimersByTimeAsync(300);
    while (patch.mock.calls.length < 7) await vi.advanceTimersByTimeAsync(100);
    s.set("b", 1);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(patch).toHaveBeenCalledTimes(8);
    vi.useRealTimers();
  });

  it("keeps the newest of two reloads", async () => {
    const answers: ((doc: object) => void)[] = [];
    const { api } = fakeApi({});
    vi.mocked(api.getSettings).mockImplementation(() => new Promise((resolve) => answers.push(resolve as (doc: object) => void)));
    const s = new SettingsStore(api);
    const both = [s.reload(), s.reload()];
    answers[1]({ list: ["1", "2"] });
    answers[0]({ list: ["1"] });
    await Promise.all(both);
    expect(s.get("list")).toEqual(["1", "2"]);
  });

  it("sends what is waiting before everything is replaced or reset", async () => {
    const { api } = fakeApi({});
    const calls: string[] = [];
    vi.mocked(api.patchSettings).mockImplementation(async () => (calls.push("patch"), {}));
    api.replaceSettings = vi.fn(async (doc) => (calls.push("replace"), doc));
    api.resetSettings = vi.fn(async () => (calls.push("reset"), {}));
    const s = new SettingsStore(api);
    s.set("a", 1);
    await s.replace({ b: 1 });
    s.set("a", 2);
    await s.resetAll();
    expect(calls).toEqual(["patch", "replace", "patch", "reset"]);
  });

  it("does not reload again after every save", async () => {
    const { api } = fakeApi({});
    const s = new SettingsStore(api);
    await s.reload();
    s.set("a", 1);
    await s.flush();
    expect(api.getSettings).toHaveBeenCalledTimes(1);
  });

  it("does not replace a change that is made and saved during the reload", async () => {
    const { api } = fakeApi({ a: 0 });
    const s = new SettingsStore(api);
    await s.load();
    let answer!: () => void;
    vi.mocked(api.getSettings).mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({ a: 0 })))).mockResolvedValue({ a: 1 });
    const reload = s.reload();
    s.set("a", 1);
    await s.flush();
    answer();
    await reload;
    expect(s.get("a")).toBe(1);
  });

  it("does not replace a change that is made during the reload", async () => {
    const { api } = fakeApi({ a: 0 });
    const s = new SettingsStore(api);
    await s.load();
    const reload = s.reload();
    s.set("a", 1);
    await reload;
    expect(s.get("a")).toBe(1);
    await s.flush();
  });
});
