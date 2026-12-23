import { describe, expect, it } from "vitest";
import { resolveLayout, type WidgetDef } from "./widgets";

const w = (id: string, extra: Partial<WidgetDef> = {}): WidgetDef => ({ id, title: id, icon: "info", render: () => document.createElement("div"), ...extra });

describe("resolveLayout", () => {
  it("keeps the stored order, drops unknown and appends new widgets", () => {
    const out = resolveLayout(
      [w("a"), w("b"), w("c", { enabledByDefault: false, size: "small" })],
      [{ id: "b", enabled: false, size: "full" }, { id: "gone", enabled: true, size: "small" }, { id: "a", enabled: true, size: "medium" }],
    );
    expect(out).toEqual([
      { id: "b", enabled: false, size: "full" },
      { id: "a", enabled: true, size: "medium" },
      { id: "c", enabled: false, size: "small" },
    ]);
  });

  it("takes what fits from a slot and the widget's own values for the rest", () => {
    const stored = [{ id: "b", enabled: false }, null, { id: "a", enabled: "yes", size: "huge" }, { id: 5 }] as never;
    expect(resolveLayout([w("a"), w("b", { size: "large" })], stored)).toEqual([
      { id: "b", enabled: false, size: "large" },
      { id: "a", enabled: true, size: "medium" },
    ]);
  });
});
