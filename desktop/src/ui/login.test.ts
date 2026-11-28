import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/core/api/client";
import type { School } from "@/core/api/types";
import { defineModule } from "@/core/module";
import { mountShell } from "@/shell/shell";
import { settle, testContext } from "@/test/ctx";
import { snapshot } from "@/test/fixtures";
import { looksLikeURL, openLogin, SEARCH_DELAY_MS } from "./login";

HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); };

const school: School = { name: "Musterschule", address: "Beispielstadt", server: "z", school: "muster", url: "https://z.webuntis.com/WebUntis/?school=muster" };
const page = defineModule({ id: "b", title: "B", icon: "info", route: { path: "/b", render: () => document.createElement("div") } });

const dialog = () => document.querySelector("dialog");
const $ = <T extends HTMLElement>(sel: string) => dialog()!.querySelector<T>(sel)!;
const type = (el: HTMLInputElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("input"));
};
const inputs = () => [...dialog()!.querySelectorAll<HTMLInputElement>("input")];
const mock = <T>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;

async function searchFor(q: string) {
  type($<HTMLInputElement>(".login-school"), q);
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS + 1);
  await settle();
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  vi.useRealTimers();
  document.querySelectorAll("dialog").forEach((d) => d.remove());
});

describe("looksLikeURL", () => {
  it("tells pasted WebUntis addresses from school names", () => {
    expect(looksLikeURL("https://z.webuntis.com/WebUntis/?school=muster")).toBe(true);
    expect(looksLikeURL("z.webuntis.com/?school=muster")).toBe(true);
    expect(looksLikeURL("Musterschule")).toBe(false);
    expect(looksLikeURL("webuntis")).toBe(false);
  });
});

describe("login dialog", () => {
  it("searches schools, logs in through the API and closes", async () => {
    const ctx = await testContext(snapshot(), [page]);
    mock(ctx.api.schools).mockResolvedValue([school]);
    const done = openLogin(ctx);
    const [, user, pass] = inputs();
    const submit = $<HTMLButtonElement>("button[type=submit]");
    expect(submit.disabled).toBe(true);

    await searchFor("HT"); // too short: no search yet
    expect(ctx.api.schools).not.toHaveBeenCalled();
    await searchFor("Muster");
    expect(ctx.api.schools).toHaveBeenCalledWith("Muster");
    $<HTMLButtonElement>(".login-result").click();
    expect($(".login-picked").textContent).toContain("Musterschule");

    type(user, " erika ");
    type(pass, "s3cret");
    expect(submit.disabled).toBe(false);
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(await done).toBe(true);
    expect(ctx.api.login).toHaveBeenCalledWith({ url: school.url, username: "erika", password: "s3cret" });
    expect(dialog()).toBeNull();
    expect(ctx.toasts.items.get().at(-1)?.body).toContain("Erika Beispiel");
  });

  it("takes a pasted WebUntis URL without searching", async () => {
    const ctx = await testContext(snapshot(), [page]);
    const done = openLogin(ctx);
    const url = "https://z.webuntis.com/WebUntis/?school=muster";
    await searchFor(url);
    expect(ctx.api.schools).not.toHaveBeenCalled();
    $<HTMLButtonElement>(".login-result").click();
    const [, user, pass] = inputs();
    type(user, "erika");
    type(pass, "pw");
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(await done).toBe(true);
    expect(ctx.api.login).toHaveBeenCalledWith({ url, username: "erika", password: "pw" });
  });

  it("keeps the dialog open and shows why a login failed", async () => {
    const ctx = await testContext(snapshot(), [page]);
    mock(ctx.api.schools).mockResolvedValue([school]);
    mock(ctx.api.login).mockRejectedValueOnce(new ApiError("login", "login failed: rejected. Nothing was saved.", 403));
    void openLogin(ctx);
    await searchFor("Muster");
    $<HTMLButtonElement>(".login-result").click();
    const [, user, pass] = inputs();
    type(user, "erika");
    type(pass, "wrong");
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    await settle();
    expect(dialog()).not.toBeNull();
    expect($(".login-error").hidden).toBe(false);
    expect($(".login-error").textContent).toContain("rejected the username or password");
    expect($<HTMLButtonElement>("button[type=submit]").disabled).toBe(false);
  });

  it("shows search problems and empty results", async () => {
    const ctx = await testContext(snapshot(), [page]);
    mock(ctx.api.schools).mockResolvedValueOnce([]).mockRejectedValueOnce(new ApiError("bad-request", "too many schools match 'Sch'; be more specific", 400));
    void openLogin(ctx);
    await searchFor("Nowhere");
    expect($(".login-results").textContent).toContain("No school found");
    await searchFor("Sch");
    expect($(".login-results").textContent).toContain("be more specific");
  });
});

describe("shell login entry points", () => {
  it("offers the login while sample data is shown, and on CLI setup errors", async () => {
    const ctx = await testContext(snapshot(), [page]);
    mock(ctx.api.status).mockResolvedValue({ version: "t", settingsPath: "", service: { provider: "sample", lastRefresh: null, nextRefresh: null, lastError: null, backend: {} } });
    const root = document.createElement("div");
    mountShell(root, ctx);
    await ctx.data.loadStatus();
    await settle();
    const btn = root.querySelector<HTMLButtonElement>(".login-btn")!;
    expect(btn.hidden).toBe(false);
    btn.click();
    expect(dialog()?.textContent).toContain("Log in to WebUntis");
    dialog()!.close();

    mock(ctx.api.status).mockResolvedValue({ version: "t", settingsPath: "", service: { provider: "cli", lastRefresh: null, nextRefresh: null, lastError: null, backend: {} } });
    await ctx.data.loadStatus();
    expect(btn.hidden).toBe(true);

    mock(ctx.api.overview).mockRejectedValueOnce(new ApiError("config", "server and school must be set", 424));
    await ctx.data.loadOverview();
    await settle();
    const bannerLogin = [...root.querySelectorAll<HTMLButtonElement>(".banner button")].find((b) => b.textContent === "Log in");
    expect(bannerLogin).toBeDefined();
    bannerLogin!.click();
    expect(dialog()).not.toBeNull();
  });
});
