import { afterEach, describe, expect, it, vi } from "vitest";
import { claimEvent } from "./tabs";

afterEach(() => {
  localStorage.clear();
  Reflect.deleteProperty(navigator, "locks");
  vi.restoreAllMocks();
});

describe("claimEvent", () => {
  it("gives each event to one tab only", async () => {
    expect(await claimEvent("7")).toBe(true);
    expect(await claimEvent("7")).toBe(false);
    expect(await claimEvent("8")).toBe(true);
    expect(await claimEvent(undefined)).toBe(true); // without an id nobody can tell
    expect(await claimEvent(undefined)).toBe(true);
  });

  it("does not remember events forever", async () => {
    for (let i = 0; i < 100; i++) await claimEvent(`${i}`);
    expect(localStorage.getItem("untis.claimedEvents")!.split(",")).toHaveLength(50);
    // the backend sends the last 50 again
    for (let i = 50; i < 100; i++) expect(await claimEvent(`${i}`)).toBe(false);
  });

  it("asks only while no other tab does", async () => {
    const request = vi.fn(async (_: string, fn: () => boolean) => fn());
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
    expect([await claimEvent("7"), await claimEvent("7")]).toEqual([true, false]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("notifies when the browser refuses the lock", async () => {
    const request = () => Promise.reject(new DOMException("denied", "SecurityError"));
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
    expect(await claimEvent("7")).toBe(true);
  });

  it("notifies rather too often when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(await claimEvent("7")).toBe(true);
  });
});
