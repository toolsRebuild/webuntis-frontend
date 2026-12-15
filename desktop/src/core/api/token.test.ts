import { afterEach, describe, expect, it, vi } from "vitest";
import { linkToken, pageToken } from "./token";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

describe("linkToken", () => {
  it("reads only a token link, not a route that mentions one", () => {
    expect(linkToken("#token=abc")).toBe("abc");
    expect(linkToken("#token=a%26b")).toBe("a&b");
    for (const hash of ["", "#", "#token=", "#/timetable", "#/timetable?token=abc", "#/x&token=abc"]) expect(linkToken(hash), hash).toBeUndefined();
  });
});

describe("pageToken", () => {
  it("takes the token out of the address and remembers it", () => {
    expect(pageToken()).toBeUndefined();
    history.replaceState(null, "", "/#token=abc");
    expect(pageToken()).toBe("abc");
    expect(location.href).not.toContain("abc");
    expect(pageToken()).toBe("abc"); // a reload or a second tab
  });

  it("prefers a new link to the remembered token", () => {
    history.replaceState(null, "", "/#token=old");
    pageToken();
    history.replaceState(null, "", "/#token=new");
    expect(pageToken()).toBe("new");
    expect(pageToken()).toBe("new");
  });

  it("works for this page load when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    history.replaceState(null, "", "/#token=abc");
    expect(pageToken()).toBe("abc");
    expect(pageToken()).toBeUndefined();
  });
});
