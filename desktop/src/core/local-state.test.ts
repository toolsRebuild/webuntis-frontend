import { describe, expect, it } from "vitest";
import { IdSet, MAX_MARKS } from "./local-state";
import { testContext } from "@/test/ctx";
import { snapshot } from "@/test/fixtures";

describe("IdSet", () => {
  it("stores marks in the settings document", async () => {
    const ctx = await testContext(snapshot(), []);
    const done = new IdSet(ctx.settings, "state.test.done");
    done.toggle("a");
    done.set("b", true);
    done.set("b", true);
    expect(ctx.settings.get("state.test.done")).toEqual(["a", "b"]);
    done.toggle("a");
    expect(done.has("a")).toBe(false);
    expect(ctx.settings.get("state.test.done")).toEqual(["b"]);
  });

  it("drops the oldest marks when there are too many", async () => {
    const full = Array.from({ length: MAX_MARKS }, (_, i) => `${i}`);
    const ctx = await testContext(snapshot(), [], { state: { test: { done: full } } });
    const done = new IdSet(ctx.settings, "state.test.done");
    done.set("0", true); // set again, so it is the newest now
    done.set("new", true);
    expect(ctx.settings.get<string[]>("state.test.done")).toHaveLength(MAX_MARKS);
    expect(["0", "1", "2", "new"].map((id) => done.has(id))).toEqual([true, false, true, true]);
  });
});
