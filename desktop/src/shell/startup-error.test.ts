import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/core/api/client";
import { startupError } from "./startup-error";

describe("startupError", () => {
  it("tells a page without a valid token to use the link", () => {
    const text = startupError(new ApiError("unauthorized", "missing or wrong token", 401)).textContent;
    expect(text).toContain("Open the address it printed in the terminal");
    expect(text).not.toContain("Could not reach");
  });

  it("shows every other error as an unreachable backend", () => {
    const text = startupError(new ApiError("network", "backend not reachable: refused")).textContent;
    expect(text).toContain("Could not reach the untis backend");
    expect(text).toContain("refused");
  });

  it("shows the reason the desktop shell gives, which is a string", () => {
    expect(startupError("untisd exited early: no access").textContent).toContain("no access");
  });

  it("lets the desktop shell start untisd again before it reloads", async () => {
    const calls: string[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async (cmd: string) => void calls.push(cmd) });
    vi.stubGlobal("location", { reload: () => calls.push("reload") });
    startupError("untisd exited early: no access").querySelector("button")!.click();
    await vi.waitFor(() => expect(calls).toEqual(["retry_backend", "reload"]));

    calls.length = 0;
    vi.unstubAllGlobals();
    vi.stubGlobal("location", { reload: () => calls.push("reload") });
    startupError(new ApiError("network", "refused")).querySelector("button")!.click();
    await vi.waitFor(() => expect(calls).toEqual(["reload"]));
    vi.unstubAllGlobals();
  });
});
