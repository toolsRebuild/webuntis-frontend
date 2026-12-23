import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api/client";
import { createApp, setupModules } from "./bootstrap";
import { defineModule } from "./module";
import { fakeApi } from "@/test/ctx";
import { snapshot } from "@/test/fixtures";

describe("createApp", () => {
  it("registers modules and their defaults, loads settings and runs setup hooks", async () => {
    const undo = vi.fn();
    const setup = vi.fn(() => undo);
    const mod = defineModule({
      id: "m", title: "M", icon: "info", setup,
      settings: [{ id: "s", title: "S", fields: [{ key: "m.flag", type: "toggle", label: "Flag", default: true }] }],
    });
    const api = fakeApi(snapshot(), { m: { other: 1 } });
    const ctx = await createApp(api, [mod]);
    expect(ctx.modules.get("m")).toBe(mod);
    expect(ctx.settings.get("m.flag")).toBe(true);
    expect(ctx.settings.get("m.other")).toBe(1);

    const teardown = setupModules(ctx);
    expect(setup).toHaveBeenCalledWith(ctx);
    teardown();
    expect(undo).toHaveBeenCalled();

    ctx.bus.emit("settings-changed", undefined);
    expect(api.getSettings).toHaveBeenCalledTimes(2);
  });

  it("tells the user for as long as settings cannot be saved", async () => {
    vi.useFakeTimers();
    const api = fakeApi(snapshot(), { ui: { language: "de" } });
    const down = new ApiError("network", "backend not reachable: boom");
    vi.mocked(api.patchSettings).mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockRejectedValueOnce(new ApiError("bad-request", "request body too large", 400));
    const ctx = await createApp(api, []);
    const toasts = () => ctx.toasts.items.get().map((t) => [t.kind, t.title, t.body]);

    ctx.settings.set("a", 1);
    await vi.advanceTimersByTimeAsync(300);
    ctx.settings.set("b", 2);
    await vi.advanceTimersByTimeAsync(300);
    expect(toasts()).toEqual([["warning", "Einstellungen konnten nicht gespeichert werden, neuer Versuch folgt", "backend not reachable: boom"]]);

    await vi.advanceTimersByTimeAsync(2_000); // a is refused for good, b is saved
    expect(toasts()).toEqual([["error", "Eine Änderung der Einstellungen wurde abgelehnt und nicht gespeichert", "request body too large"]]);
    vi.useRealTimers();
  });

  it("keeps one message, although the reason names a new file every time", async () => {
    vi.useFakeTimers();
    const api = fakeApi(snapshot(), {});
    let n = 0;
    vi.mocked(api.patchSettings).mockImplementation(async () => {
      throw new ApiError("internal", `write .settings-${++n}.json: no space left on device`, 500);
    });
    const ctx = await createApp(api, []);
    ctx.settings.set("a", 1);
    await vi.advanceTimersByTimeAsync(300);
    const shown = ctx.toasts.items.get().map((t) => t.id);
    expect(shown).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ctx.toasts.items.get().map((t) => [t.id, t.body])).toEqual([[shown[0], "write .settings-1.json: no space left on device"]]);
    ctx.toasts.dismiss(shown[0]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ctx.toasts.items.get()).toEqual([]);
    vi.useRealTimers();
  });

  it("asks for the state of the update at the start and when the backend is back", async () => {
    const api = fakeApi(snapshot(), {});
    let state: (connected: boolean) => void = () => {};
    vi.mocked(api.events).mockImplementation((_, fn) => ((state = fn!), () => {}));
    const ctx = await createApp(api, []);
    const load = vi.spyOn(ctx.update, "load");
    ctx.data.start();
    state(true);
    expect(load).toHaveBeenCalledTimes(1);
    state(false);
    state(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows why saving fails now, not why it failed first", async () => {
    vi.useFakeTimers();
    const api = fakeApi(snapshot(), {});
    vi.mocked(api.patchSettings)
      .mockRejectedValueOnce(new ApiError("network", "backend not reachable"))
      .mockRejectedValue(new ApiError("unauthorized", "missing or wrong token", 401));
    const ctx = await createApp(api, []);
    ctx.settings.set("a", 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ctx.toasts.items.get().map((t) => t.body)).toEqual(["missing or wrong token"]);
    vi.useRealTimers();
  });

  it("tells the user again in the next outage", async () => {
    vi.useFakeTimers();
    const api = fakeApi(snapshot(), {});
    const ctx = await createApp(api, []);
    for (const reason of ["first", "second"]) {
      vi.mocked(api.patchSettings).mockRejectedValueOnce(new ApiError("network", reason));
      ctx.settings.set("a", reason);
      await vi.advanceTimersByTimeAsync(300);
      expect(ctx.toasts.items.get().map((t) => t.body)).toEqual([reason]);
      await vi.advanceTimersByTimeAsync(3_000); // saved
      expect(ctx.toasts.items.get()).toEqual([]);
    }
    vi.useRealTimers();
  });

  it("loads what another window saved while this one was not connected", async () => {
    const api = fakeApi(snapshot(), { list: ["1"] });
    let state: (connected: boolean) => void = () => {};
    vi.mocked(api.events).mockImplementation((_, fn) => ((state = fn!), () => {}));
    const ctx = await createApp(api, []);
    ctx.data.start();
    state(false);
    vi.mocked(api.getSettings).mockResolvedValue({ list: ["1", "2"] }); // the other window
    state(true);
    await vi.waitFor(() => expect(ctx.settings.get("list")).toEqual(["1", "2"]));
  });

  it("saves what is waiting as soon as the backend is back", async () => {
    vi.useFakeTimers();
    const api = fakeApi(snapshot(), {});
    let state: (connected: boolean) => void = () => {};
    vi.mocked(api.events).mockImplementation((_, fn) => ((state = fn!), () => {}));
    const failed = new ApiError("network", "down");
    vi.mocked(api.patchSettings).mockRejectedValueOnce(failed).mockRejectedValueOnce(failed).mockRejectedValueOnce(failed);
    const ctx = await createApp(api, []);
    ctx.data.start();
    ctx.settings.set("a", 1);
    await vi.advanceTimersByTimeAsync(7_000); // three attempts, the next one 8 s later
    expect(api.patchSettings).toHaveBeenCalledTimes(3);
    state(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.patchSettings).toHaveBeenCalledTimes(4);
    expect(ctx.toasts.items.get()).toEqual([]);
    vi.useRealTimers();
  });
});
