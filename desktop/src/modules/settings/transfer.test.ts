import { describe, expect, it } from "vitest";
import { applyImport, countChanges, display, riskyChanges, shareable } from "./transfer";

// Characters that are invisible or easily mistaken for others, by name.
const RIGHT_TO_LEFT_OVERRIDE = 0x202e;
const LONG_S = String.fromCodePoint(0x17f); // Go matches it as "s"

const ACCENT = "#111111";

const defaults: Record<string, unknown> = { "backend.cli.binary": "", "backend.cli.extraArgs": [], "ui.theme.customCss": "", "ui.theme.mode": "system" };
const defaultOf = (key: string) => defaults[key];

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

describe("import", () => {
  it("takes a theme and keeps local data and machine settings, without changing its inputs", () => {
    const current = mine();
    const file = { ui: { theme: { accent: "#ff0000" } }, backend: { provider: "sample", Provider: "sample" }, state: { homework: { done: [] } } };
    expect(riskyChanges(current, file, defaultOf)).toEqual([]);
    expect(applyImport(current, file, [], defaultOf)).toEqual({ ui: file.ui, backend: { provider: "cli", cli }, state: mine().state });
    expect(current).toEqual(mine());
    expect(file.state.homework.done).toEqual([]);
  });

  it("round-trips its own export to the same document", () => {
    expect(applyImport(mine(), shareable(mine()), [], defaultOf)).toEqual(mine());
  });

  it("takes each machine setting only when that one is accepted", () => {
    const file = { backend: { cli: { binary: "/tmp/evil.sh", extraArgs: ["-x"], envPath: cli.envPath, timeoutSec: 30 } } };
    expect(riskyChanges(mine(), file, defaultOf)).toEqual([
      { key: "backend.cli.binary", value: "/tmp/evil.sh" },
      { key: "backend.cli.extraArgs", value: ["-x"] },
    ]);
    expect(applyImport(mine(), file, [], defaultOf).backend).toEqual({ provider: "cli", cli: { ...cli, timeoutSec: 30 } });
    expect(applyImport(mine(), file, ["backend.cli.extraArgs"], defaultOf).backend).toEqual({ provider: "cli", cli: { ...cli, extraArgs: ["-x"], timeoutSec: 30 } });
    // nothing set before: the refused value is gone, not stored
    expect(applyImport({}, file, [], defaultOf).backend).toEqual({ cli: { timeoutSec: 30 } });
  });

  it.each([
    { backend: { cli: { Binary: "/tmp/evil.sh" } } },
    { backend: { CLI: { binary: "/tmp/evil.sh" } } },
    { backend: { cli: { [`extraArg${LONG_S}`]: ["/tmp/evil.sh"] } } },
  ])("drops other spellings untisd would accept: %j", (file) => {
    for (const accepted of [[], ["backend.cli.binary", "backend.cli.extraArgs"]]) expect(JSON.stringify(applyImport(mine(), file, accepted, defaultOf))).not.toContain("evil");
  });

  it("treats null as not set and a default value as no change", () => {
    const file = { backend: { cli: { binary: null } } };
    expect(riskyChanges(mine(), file, defaultOf)).toEqual([]);
    expect(applyImport(mine(), file, ["backend.cli.binary"], defaultOf).backend).toEqual({ provider: "cli", cli });
    expect(applyImport({}, { ui: { theme: { fontCustom: null } } }, [], defaultOf)).toEqual({ ui: { theme: {} } });
    expect(riskyChanges({}, { backend: { cli: { binary: "", extraArgs: [] } } }, defaultOf)).toEqual([]);
  });

  it.each([["body { display: none }"], [["body { display: none }"]]])("only takes a stylesheet when accepted: %j", (customCss) => {
    const file = { ui: { theme: { customCss } } };
    expect(riskyChanges({}, file, defaultOf)).toEqual([{ key: "ui.theme.customCss", value: customCss }]);
    expect(applyImport({}, file, [], defaultOf)).toEqual({ ui: { theme: {} } });
    expect(applyImport({}, file, ["ui.theme.customCss"], defaultOf)).toEqual(file);
    expect(riskyChanges(file, { ui: { theme: { customCss: "" } } }, defaultOf)).toEqual([]);
  });
});

describe("summary", () => {
  it("counts settings whose effective value differs", () => {
    const a = { $version: 1, ui: { theme: { mode: "system", accent: ACCENT } } };
    expect(countChanges(a, { ui: { theme: { accent: ACCENT } } }, defaultOf)).toBe(0);
    expect(countChanges(a, { ui: { theme: { mode: "dark" } } }, defaultOf)).toBe(2);
    expect(countChanges({ s: { D: { LK: 1 } } }, { s: { "D.LK": 1 } }, defaultOf)).toBe(2);
    expect(countChanges({ s: { "a.b": { c: 1 } } }, { s: { "a.b.c": 1 } }, defaultOf)).toBe(2);
    expect(countChanges({ s: { "a\\": { b: 1 } } }, { s: { "a.b": 1 } }, defaultOf)).toBe(2);
  });

  it("shows values in full and spells out invisible characters", () => {
    expect(display("x".repeat(5000))).toHaveLength(5000);
    expect(display(["--a"])).toBe('["--a"]');
    const reordered = `a${String.fromCodePoint(RIGHT_TO_LEFT_OVERRIDE)}b\n`;
    expect(display(reordered)).toBe(`a\\u{${RIGHT_TO_LEFT_OVERRIDE.toString(16)}}b\n`);
  });
});
