import { describe, expect, it } from "vitest";
import { shareable } from "./transfer";

const cli = { binary: "/home/anna/bin/untis", extraArgs: ["--profile", "anna"], configPath: "/home/anna/config.json", envPath: "/home/anna/.env" };
const mine = () => ({
  ui: { theme: { accent: "#123456" } },
  backend: { provider: "cli", cli: { ...cli, timeoutSec: 60 } },
  state: { homework: { done: ["1"] }, notifications: { history: [{ title: "MATH is cancelled" }] } },
});

describe("shareable", () => {
  it("leaves out local data and machine settings, and does not change its input", () => {
    const doc = mine();
    expect(shareable(doc)).toEqual({ ui: { theme: { accent: "#123456" } }, backend: { cli: { timeoutSec: 60 } } });
    expect(shareable({ backend: { Provider: "cli", CLI: { binary: "/home/anna/x" }, cli: { Binary: "/home/anna/x" } } })).toEqual({ backend: { cli: {} } });
    expect(doc).toEqual(mine());
    expect(shareable({})).toEqual({});
  });
});
