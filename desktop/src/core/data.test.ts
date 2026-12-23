import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "./api/client";
import type { BackendEvent } from "./api/types";
import { createBus } from "./app";
import { DataService } from "./data";
import { snapshot } from "@/test/fixtures";

function setup(over: Partial<Record<keyof ApiClient, unknown>> = {}) {
  let emit: (ev: BackendEvent) => void = () => {};
  const api = {
    overview: vi.fn(async () => snapshot()),
    status: vi.fn(async () => ({ version: "t" })),
    snapshot: vi.fn(async () => snapshot()),
    refresh: vi.fn(async () => ({ snapshot: snapshot(), changes: [{ kind: "cancelled" }] })),
    events: vi.fn((fn: (ev: BackendEvent) => void, state: (c: boolean) => void) => {
      emit = fn;
      state(true);
      return () => {};
    }),
    ...over,
  } as unknown as ApiClient;
  const bus = createBus();
  const data = new DataService(api, bus);
  return { api, bus, data, emit: (ev: BackendEvent) => emit(ev) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A snapshot told apart by its provider name. */
const from = (provider: string) => snapshot({ meta: { ...snapshot().meta, provider } });

/** The same for snapshots of other days, and the event that announces them. */
const days = (provider: string, to: string, start = "2026-10-01") => snapshot({ meta: { ...snapshot().meta, provider, from: start, to } });
const moved = (to: string, start = "2026-10-01"): BackendEvent => ({ type: "snapshot", at: "", data: { from: start, to } });

/** An api.overview that answers each call only when the test says so. */
function controlledOverview() {
  const calls: ReturnType<typeof deferred<ReturnType<typeof snapshot>>>[] = [];
  const overview = vi.fn(() => {
    const d = deferred<ReturnType<typeof snapshot>>();
    calls.push(d);
    return d.promise;
  });
  return { overview, calls };
}

describe("DataService", () => {
  it("loads overview and status on start and tracks the connection", async () => {
    const { data } = setup();
    data.start();
    await tick();
    expect(data.overview.get()?.lessons.length).toBeGreaterThan(0);
    expect(data.status.get()?.version).toBe("t");
    expect(data.connected.get()).toBe(true);
  });

  it("loads everything again when the backend is back", async () => {
    let state: (connected: boolean) => void = () => {};
    const { api, data } = setup({ events: vi.fn((_: unknown, fn: typeof state) => ((state = fn), () => {})) });
    data.start();
    state(true);
    await tick();
    expect(api.overview).toHaveBeenCalledTimes(1);

    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError("network", "backend not reachable"));
    state(false);
    await expect(data.refresh()).rejects.toThrow();
    const rev = data.revision.get();
    state(false); // the browser tries again and again
    state(true);
    await tick();
    expect(api.overview).toHaveBeenCalledTimes(2);
    expect(data.error.get()).toBeNull();
    expect(data.revision.get()).toBe(rev + 1);
    expect(api.status).toHaveBeenCalledTimes(2);
  });

  it("caches windows until the next snapshot event", async () => {
    const { api, data, emit } = setup();
    data.start();
    await data.window("2026-10-05", "2026-10-11");
    await data.window("2026-10-05", "2026-10-11");
    expect(api.snapshot).toHaveBeenCalledTimes(1);
    const rev = data.revision.get();
    emit({ type: "snapshot", at: "" });
    expect(data.revision.get()).toBe(rev + 1);
    await data.window("2026-10-05", "2026-10-11");
    expect(api.snapshot).toHaveBeenCalledTimes(2);
  });

  it("reloads the service status after a background refresh", async () => {
    // the status page shows lastRefresh/nextRefresh/lastError, which a
    // background refresh changes without any other event
    let st = { version: "t", service: { lastRefresh: "2026-10-07T08:00:00Z" } };
    const { api, data, emit } = setup({ status: vi.fn(async () => structuredClone(st)) });
    data.start();
    await tick();
    expect(data.status.get()?.service.lastRefresh).toBe("2026-10-07T08:00:00Z");

    st = { version: "t", service: { lastRefresh: "2026-10-07T09:00:00Z" } };
    emit({ type: "snapshot", at: "" });
    await tick();
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(data.status.get()?.service.lastRefresh).toBe("2026-10-07T09:00:00Z");
  });

  it("forwards update events to the bus", () => {
    const { bus, data, emit } = setup();
    const seen = vi.fn();
    bus.on("update", seen);
    data.start();
    emit({ type: "update", at: "", data: { state: "available", latest: "1.1.0" } });
    expect(seen).toHaveBeenCalledWith({ state: "available", latest: "1.1.0" });
  });

  it("forwards change events to the bus", () => {
    const { bus, data, emit } = setup();
    const seen = vi.fn();
    bus.on("changes", seen);
    data.start();
    emit({ type: "changes", at: "", data: [{ kind: "cancelled" }] });
    expect(seen).toHaveBeenCalledWith({ list: [{ kind: "cancelled" }], at: "", id: undefined });
  });

  it("keeps errors as ErrorInfo and clears them on success", async () => {
    let fail = true;
    const { data } = setup({
      overview: vi.fn(async () => {
        if (fail) throw new ApiError("login", "bad password", 403);
        return snapshot();
      }),
    });
    await data.loadOverview();
    expect(data.error.get()).toEqual({ kind: "login", message: "bad password" });
    fail = false;
    await data.loadOverview();
    expect(data.error.get()).toBeNull();
  });

  it("refresh returns the detected changes", async () => {
    const { data } = setup();
    expect(await data.refresh()).toEqual([{ kind: "cancelled" }]);
    expect(data.loading.get()).toBe(false);
  });

  it("remembers the last change event so the next visit gets what it missed", () => {
    localStorage.clear();
    const first = setup();
    first.data.start();
    expect(vi.mocked(first.api.events).mock.calls[0][2]).toBeUndefined(); // nothing seen yet
    first.emit({ type: "changes", at: "", data: [], id: "1763370000000042" });

    const next = setup(); // a new page, e.g. the tab opened again the next morning
    next.data.start();
    expect(vi.mocked(next.api.events).mock.calls[0][2]).toBe("1763370000000042");
    localStorage.clear();
  });

  it("still shows changes when the browser blocks storage", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { bus, data, emit } = setup();
    const seen = vi.fn();
    bus.on("changes", seen);
    data.start();
    emit({ type: "changes", at: "", data: [{ kind: "cancelled" }], id: "7" });
    expect(seen).toHaveBeenCalledWith({ list: [{ kind: "cancelled" }], at: "", id: "7" });
    get.mockRestore();
    set.mockRestore();
  });

  it("never lets an older overview answer replace a newer one", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const first = data.loadOverview();
    const second = data.loadOverview();
    calls[1].resolve(from("new"));
    await second;
    calls[0].resolve(from("old")); // the slow first answer arrives last
    await first;
    expect(data.overview.get()?.meta.provider).toBe("new");
  });

  it("still shows an older answer while the newer one is outstanding", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const first = data.loadOverview();
    void data.loadOverview();
    calls[0].resolve(from("old"));
    await first;
    expect(data.overview.get()?.meta.provider).toBe("old"); // better than nothing
    calls[1].resolve(from("new"));
    await tick();
    expect(data.overview.get()?.meta.provider).toBe("new");
  });

  it("drops answers to loads started before a provider switch", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start(); // loads the sample overview
    emit({ type: "provider", at: "" }); // the user switches to the CLI meanwhile
    calls[0].resolve(from("sample"));
    await tick();
    expect(data.overview.get()).toBeNull();

    emit({ type: "snapshot", at: "" }); // the CLI's first refresh is done
    calls[1].resolve(from("cli"));
    await tick();
    expect(data.overview.get()?.meta.provider).toBe("cli");
  });

  it("does not let a load started before the refresh button overwrite its result", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview, refresh: vi.fn(async () => ({ snapshot: from("refreshed"), changes: [] })) });
    const load = data.loadOverview();
    await data.refresh();
    calls[0].resolve(from("before"));
    await load;
    expect(data.overview.get()?.meta.provider).toBe("refreshed");
  });

  it.each(["answer", "failure"])("shows the %s of a fresh load that a cached answer has overtaken", async (kind) => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const retry = data.loadOverview(true); // asks WebUntis, which takes a while
    const event = data.loadOverview(); // answered from untisd's cache
    calls[1].resolve(from("cached"));
    await event;
    if (kind === "answer") calls[0].resolve(from("fresh"));
    else calls[0].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect([data.overview.get()?.meta.provider, data.error.get()?.message]).toEqual(kind === "answer" ? ["fresh", undefined] : ["cached", "timeout"]);
  });

  it("shows why the refresh button failed, unless a newer answer is there", async () => {
    const failed = deferred<never>();
    const refresh = vi.fn().mockRejectedValueOnce(new ApiError("login", "bad password", 403)).mockReturnValueOnce(failed.promise);
    const { data } = setup({ refresh });
    await expect(data.refresh()).rejects.toThrow("bad password");
    expect(data.error.get()?.message).toBe("bad password");

    const old = data.refresh();
    await data.loadOverview(true);
    failed.reject(new ApiError("unreachable", "timeout", 502));
    await expect(old).rejects.toThrow("timeout");
    expect(data.error.get()).toBeNull();
  });

  it("shows an older answer after a newer load has failed, and keeps the error", async () => {
    const { overview, calls } = controlledOverview();
    const refresh = vi.fn().mockRejectedValue(new ApiError("unreachable", "timeout", 502));
    const { data } = setup({ overview, refresh });
    const first = data.loadOverview();
    await expect(data.refresh()).rejects.toThrow("timeout");
    calls[0].resolve(from("first"));
    await first;
    expect([data.overview.get()?.meta.provider, data.error.get()?.message]).toEqual(["first", "timeout"]);
  });

  it.each(["answer", "failure"])("drops the %s of a fresh load for days that are no longer shown", async (kind) => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("start", "2026-12-01"));
    await tick();
    const retry = data.loadOverview(true);
    emit(moved("2027-01-01")); // "Days ahead" was changed
    calls[2].resolve(days("new", "2027-01-01"));
    await tick();
    if (kind === "answer") calls[1].resolve(days("old", "2026-12-01"));
    else calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect([data.overview.get()?.meta.provider, data.error.get()]).toEqual(["new", null]);
  });

  it.each(["answer", "failure"])("drops the %s of Retry for the old days on an empty page", async (kind) => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].reject(new ApiError("unreachable", "timeout", 502)); // nothing is shown yet
    await tick();
    const retry = data.loadOverview(true);
    emit(moved("2026-12-01", "2026-09-01")); // "Days back" was changed
    calls[2].resolve(days("new", "2026-12-01", "2026-09-01"));
    await tick();
    if (kind === "answer") calls[1].resolve(days("old", "2026-12-01"));
    else calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect([data.overview.get()?.meta.provider, data.error.get()]).toEqual(["new", null]);
  });

  it("shows the answer of Retry when its days are shown again", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("cached", "2026-12-01"));
    await tick();
    const retry = data.loadOverview(true);
    emit(moved("2027-01-01"));
    calls[2].resolve(days("other", "2027-01-01"));
    await tick();
    emit(moved("2026-12-01")); // changed back, answered from the cache
    calls[3].resolve(days("cached", "2026-12-01"));
    await tick();
    calls[1].resolve(days("fresh", "2026-12-01"));
    await retry;
    expect(data.overview.get()?.meta.provider).toBe("fresh");
  });

  it("keeps the failure of Retry after an event for the same days", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("cached", "2026-12-01"));
    await tick();
    const retry = data.loadOverview(true);
    emit(moved("2026-12-01"));
    calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect(data.error.get()?.message).toBe("timeout");
  });

  it("shows why the load after a login failed, although the background refresh was faster", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("sample", "2026-12-01"));
    await tick();
    emit({ type: "provider", at: "" }); // the login switches from the sample data to the CLI
    const login = data.loadOverview(true);
    emit(moved("2026-12-01")); // the background refresh is done, for the same days
    calls[2].resolve(days("cli", "2026-12-01"));
    await tick();
    calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await login;
    expect(data.error.get()?.message).toBe("timeout");
  });

  it("remembers the new days although their load failed", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("start", "2026-12-01"));
    await tick();
    emit(moved("2027-01-01"));
    calls[1].reject(new ApiError("network", "gone", 0));
    await tick();
    const retry = data.loadOverview(true);
    emit(moved("2027-01-01")); // the same days again
    calls[3].resolve(days("new", "2027-01-01"));
    await tick();
    calls[2].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect(data.error.get()?.message).toBe("timeout");
  });

  it("shows an answer of the new source to a load from before the switch", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].reject(new ApiError("unreachable", "timeout", 502));
    await tick();
    const retry = data.loadOverview(true);
    emit({ type: "provider", at: "", data: { provider: "cli" } }); // untisd starts the load over with the new source
    emit({ type: "error", at: "", data: { kind: "unreachable", message: "background" } });
    calls[1].resolve(from("cli"));
    await retry;
    expect([data.overview.get()?.meta.provider, data.error.get()]).toEqual(["cli", null]);
  });

  it("shows an answer of the new source although a newer one of the old source was shown", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    const loads = [data.loadOverview(true), data.loadOverview(true)];
    calls[2].resolve(from("sample"));
    await tick();
    emit({ type: "provider", at: "", data: { provider: "cli" } });
    calls[1].resolve(from("cli"));
    await Promise.all(loads);
    expect(data.overview.get()?.meta.provider).toBe("cli");
  });

  it("shows why a load failed that untisd started over with the new source", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("cli", "2026-12-01"));
    await tick();
    const retry = data.loadOverview(true);
    emit({ type: "provider", at: "", data: { provider: "cli" } }); // an option of the CLI was changed
    emit(moved("2026-12-01")); // the background refresh works
    calls[2].resolve(days("cli", "2026-12-01"));
    await tick();
    calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await retry;
    expect(data.error.get()?.message).toBe("timeout");
  });

  it("shows nothing of the old source after a switch, but any answer of the new one", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    const later = data.loadOverview();
    calls[1].resolve(from("sample"));
    await later;
    emit({ type: "provider", at: "", data: { provider: "cli" } });
    expect(data.overview.get()).toBeNull();
    calls[0].resolve(from("cli")); // started before the one that was shown
    await tick();
    expect(data.overview.get()?.meta.provider).toBe("cli");
  });

  it("is loading while a single load runs", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const load = data.loadOverview();
    expect(data.loading.get()).toBe(true);
    calls[0].resolve(from("new"));
    await load;
    expect(data.loading.get()).toBe(false);
  });

  it("shows why the load for the new days failed", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    calls[0].resolve(days("start", "2026-12-01"));
    await tick();
    emit(moved("2027-01-01"));
    calls[1].reject(new ApiError("unreachable", "timeout", 502));
    await tick();
    expect(data.error.get()?.message).toBe("timeout");
  });

  it("does not let an older failure replace a newer one", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    data.start();
    const loads = [data.loadOverview(), data.loadOverview()];
    calls[2].reject(new ApiError("login", "newest", 401));
    await tick();
    calls[0].reject(new ApiError("unreachable", "oldest", 502));
    await tick();
    expect(data.error.get()?.message).toBe("newest");
    calls[1].resolve(days("between", "2026-12-01")); // says nothing about the newest
    await Promise.all(loads);
    expect(data.error.get()?.message).toBe("newest");
    expect(data.overview.get()?.meta.provider).toBe("between");
  });

  it("drops a fresh answer of the old source after a switch", async () => {
    const { overview, calls } = controlledOverview();
    const { data, emit } = setup({ overview });
    data.start();
    const retry = data.loadOverview(true);
    emit({ type: "provider", at: "" });
    calls[1].resolve(from("sample"));
    await retry;
    expect(data.overview.get()).toBeNull();
  });

  it("does not let an older cached answer replace a fresh one", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const loads = [data.loadOverview(true), data.loadOverview(), data.loadOverview()];
    for (const [i, name] of [[2, "cached"], [0, "fresh"], [1, "older"]] as const) {
      calls[i].resolve(from(name));
      await loads[i];
    }
    expect(data.overview.get()?.meta.provider).toBe("fresh");
  });

  it.each(["answer", "failure"])("shows the %s of the refresh button that a cached answer has overtaken", async (kind) => {
    const answer = deferred<{ snapshot: ReturnType<typeof snapshot>; changes: never[] }>();
    const { data } = setup({ refresh: vi.fn(() => answer.promise) });
    const refresh = data.refresh().catch(() => undefined);
    await data.loadOverview();
    if (kind === "answer") answer.resolve({ snapshot: from("fresh"), changes: [] });
    else answer.reject(new ApiError("unreachable", "timeout", 502));
    await refresh;
    expect(kind === "answer" ? data.overview.get()?.meta.provider : data.error.get()?.message).toBe(kind === "answer" ? "fresh" : "timeout");
  });

  it("clears the error when the refresh button works again", async () => {
    const refresh = vi.fn().mockRejectedValueOnce(new ApiError("unreachable", "timeout", 502)).mockResolvedValue({ snapshot: from("fresh"), changes: [] });
    const { data } = setup({ refresh });
    await expect(data.refresh()).rejects.toThrow("timeout");
    await data.refresh();
    expect(data.error.get()).toBeNull();
  });

  it("asks again for a window that could not be loaded", async () => {
    const snapshotFn = vi.fn().mockRejectedValueOnce(new ApiError("unreachable", "timeout", 502)).mockResolvedValue(snapshot());
    const { data } = setup({ snapshot: snapshotFn });
    await expect(data.window("2026-10-05", "2026-10-11")).rejects.toThrow("timeout");
    await data.window("2026-10-05", "2026-10-11");
    expect(snapshotFn).toHaveBeenCalledTimes(2);
  });

  it("does not let an older failure hide a newer success", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const first = data.loadOverview();
    const second = data.loadOverview();
    calls[1].resolve(from("new"));
    await second;
    calls[0].reject(new ApiError("unreachable", "timeout", 502));
    await first;
    expect(data.error.get()).toBeNull();
    expect(data.overview.get()?.meta.provider).toBe("new");
  });

  it("keeps loading on until every load is done", async () => {
    const { overview, calls } = controlledOverview();
    const { data } = setup({ overview });
    const first = data.loadOverview();
    const second = data.loadOverview();
    calls[1].resolve(from("new"));
    await second;
    expect(data.loading.get()).toBe(true);
    calls[0].resolve(from("old"));
    await first;
    expect(data.loading.get()).toBe(false);
  });

  it("keeps the newer cached window when a request from before a snapshot event fails", async () => {
    const slow = deferred<ReturnType<typeof snapshot>>();
    const snapshotFn = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(snapshot());
    const { data, emit } = setup({ snapshot: snapshotFn });
    data.start();
    const old = data.window("2026-10-05", "2026-10-11");
    emit({ type: "snapshot", at: "" }); // the cache is cleared, the view asks again
    await data.window("2026-10-05", "2026-10-11");
    slow.reject(new ApiError("unreachable", "timeout", 502)); // the old request fails late
    await expect(old).rejects.toThrow("timeout");
    await data.window("2026-10-05", "2026-10-11");
    expect(snapshotFn).toHaveBeenCalledTimes(2); // the newer entry is still cached
  });
});
