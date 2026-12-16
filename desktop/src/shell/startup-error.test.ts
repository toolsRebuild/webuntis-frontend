import { describe, expect, it } from "vitest";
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
});
