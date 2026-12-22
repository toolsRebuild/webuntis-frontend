import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./api/client";
import { SettingsStore, editList } from "./settings";

describe("SettingsStore.edit", () => {
  it("sends each edit of a list alone, in order with the other changes", async () => {
    const patches: unknown[] = [];
    const patchSettings = vi.fn(async (patch: unknown) => patches.push(patch));
    const s = new SettingsStore({ getSettings: async () => ({ list: ["a"] }), patchSettings } as unknown as ApiClient);
    await s.load();
    s.set("x", 1);
    s.edit("list", { append: ["b"], keep: 2 });
    s.edit("list", { append: ["c"], keep: 2 });
    s.edit("list", { remove: ["b"] });
    s.set("x", 2);
    expect(s.get("list")).toEqual(["c"]);
    await s.flush();
    expect(patches).toEqual([
      { x: 1 },
      { list: { $edit: { append: ["b"], keep: 2 } } },
      { list: { $edit: { append: ["c"], keep: 2 } } },
      { list: { $edit: { remove: ["b"] } } },
      { x: 2 },
    ]);
  });
});

// The same cases as TestPatchEditsLists in the backend.
describe("editList", () => {
  it.each<[string, unknown, Parameters<typeof editList>[1], unknown[]]>([
    ["append", ["a", "b"], { append: ["c"] }, ["a", "b", "c"]],
    ["append what is there", ["a", "b"], { append: ["a"] }, ["b", "a"]],
    ["remove", ["a", "b"], { remove: ["a", "x"] }, ["b"]],
    ["keep the newest at the end", ["a", "b"], { append: ["c"], keep: 2 }, ["b", "c"]],
    ["keep the newest at the start", [{ at: "2" }, { at: "1" }], { prepend: [{ at: "3" }], keep: 2 }, [{ at: "3" }, { at: "2" }]],
    ["the same entry of two windows", [{ at: "1" }], { prepend: [{ at: "1" }] }, [{ at: "1" }]],
    ["keep nothing", ["a"], { prepend: ["b"], keep: 0 }, []],
    ["no list yet", undefined, { append: ["a"] }, ["a"]],
    ["not a list", "MATH", { append: ["a"] }, ["a"]],
  ])("%s", (_, old, edit, want) => {
    expect(editList(old, edit)).toEqual(want);
    expect(editList(editList(old, edit), edit)).toEqual(want);
  });
});
