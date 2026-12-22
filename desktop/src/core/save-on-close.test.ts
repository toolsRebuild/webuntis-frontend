import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./api/client";
import { saveOnClose } from "./save-on-close";
import { SettingsStore } from "./settings";

const tauri = vi.hoisted(() => ({ close: undefined as (() => Promise<void>) | undefined }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async (fn: () => Promise<void>) => void (tauri.close = fn) }),
}));

const store = (patchSettings: ApiClient["patchSettings"]) =>
  new SettingsStore({ getSettings: async () => ({}), patchSettings } as unknown as ApiClient);

afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.useRealTimers();
});

describe("saveOnClose", () => {
  it("sends a change made right before the page is closed", async () => {
    const patch = vi.fn(async (_: unknown) => ({}));
    const s = store(patch);
    await saveOnClose(s);
    s.set("a", 1);
    void s.flush();
    s.set("b", 2);
    window.dispatchEvent(new Event("pagehide"));
    // at once, although the first one has no answer yet: nothing runs later
    expect(patch.mock.calls).toEqual([[{ a: 1 }], [{ b: 2 }]]);
    await s.flush();
  });

  it("sends the last change when the page of the desktop app is reloaded", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    const patch = vi.fn(async (_: unknown) => ({}));
    const s = store(patch);
    await saveOnClose(s);
    s.set("a", 1);
    window.dispatchEvent(new Event("beforeunload")); // both events come with a reload
    window.dispatchEvent(new Event("pagehide"));
    expect(patch).toHaveBeenCalledWith({ a: 1 });
    await s.flush();
  });

  it("keeps the window of the desktop app open until everything is saved", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    let answer: () => void = () => {};
    const s = store(() => new Promise((resolve) => (answer = () => resolve({}))));
    await saveOnClose(s);
    s.set("a", 1);
    const closed = vi.fn();
    const closing = tauri.close!().then(closed);
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).not.toHaveBeenCalled();
    answer();
    await closing;
  });

  it("closes the window without an answer of the backend as well", async () => {
    vi.useFakeTimers();
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    for (const patch of [() => new Promise<never>(() => {}), () => Promise.reject(new Error("down"))]) {
      const s = store(patch);
      await saveOnClose(s);
      s.set("a", 1);
      const closing = tauri.close!();
      await vi.advanceTimersByTimeAsync(1_000);
      await closing;
    }
  });
});
