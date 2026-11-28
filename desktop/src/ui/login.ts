import type { School } from "@/core/api/types";
import type { AppContext } from "@/core/app";
import { h, replace } from "@/core/dom";
import { icon } from "@/core/icons";
import { openDialog } from "./dialog";

/** Waits this long after the last keystroke before searching. */
export const SEARCH_DELAY_MS = 350;
/** WebUntis's school search needs a few letters. */
export const MIN_QUERY = 3;

/** A pasted WebUntis address instead of a school name. */
export function looksLikeURL(text: string): boolean {
  const s = text.trim().toLowerCase();
  return s.includes("://") || /(^|\.)webuntis\.com(\/|$|\?|#)/.test(s);
}

/**
 * The login dialog: pick the school, enter username and password. The
 * backend runs `untis init` with them; the CLI tests the login, saves its
 * config and the data source switches to it. Resolves true after a
 * successful login.
 */
export async function openLogin(ctx: AppContext): Promise<boolean> {
  const t = ctx.i18n.t.bind(ctx.i18n);
  let chosen: { name: string; detail: string; url: string } | null = null;
  let ok = false;
  let searchSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const query = h("input", {
    type: "text",
    class: "input login-school",
    attrs: { placeholder: t("Name or town of your school, or a WebUntis URL"), autocomplete: "off", spellcheck: "false", "aria-label": t("School") },
  });
  const results = h("div", { class: "login-results", attrs: { role: "listbox", "aria-label": t("Schools") } });
  const picked = h("div", { class: "login-picked", hidden: true });
  const username = h("input", { type: "text", class: "input", attrs: { autocomplete: "username", spellcheck: "false", "aria-label": t("Username") } });
  const password = h("input", { type: "password", class: "input", attrs: { autocomplete: "current-password", "aria-label": t("Password") } });
  const error = h("div", { class: "login-error", hidden: true, attrs: { role: "alert" } });
  const submit = h("button", { type: "submit", class: "btn primary" }, icon("login", 16), h("span", null, t("Log in")));
  const cancel = h("button", { type: "button", class: "btn" }, t("Cancel"));

  const showError = (msg: string | null) => {
    error.hidden = !msg;
    error.textContent = msg ?? "";
  };
  const update = () => {
    submit.disabled = !chosen || !username.value.trim() || !password.value;
  };
  const choose = (c: typeof chosen) => {
    chosen = c;
    query.hidden = !!c;
    picked.hidden = !c;
    replace(results);
    if (c) {
      const change = h("button", { type: "button", class: "btn small" }, t("Change"));
      change.addEventListener("click", () => {
        choose(null);
        query.focus();
      });
      replace(picked, icon("check", 16), h("div", { class: "login-picked-text" }, h("strong", null, c.name), c.detail ? h("div", { class: "small muted" }, c.detail) : null), change);
      username.focus();
    }
    update();
  };
  const schoolButton = (s: School) => {
    const b = h(
      "button",
      { type: "button", class: "login-result", attrs: { role: "option" } },
      h("strong", null, s.name),
      h("span", { class: "small muted" }, [s.address, `${s.server}.webuntis.com`].filter(Boolean).join(" · ")),
    );
    b.addEventListener("click", () => choose({ name: s.name, detail: s.address, url: s.url }));
    return b;
  };

  const search = async () => {
    const q = query.value.trim();
    const seq = ++searchSeq;
    if (looksLikeURL(q)) {
      replace(results, h("button", { type: "button", class: "login-result" }, h("strong", null, t("Use this WebUntis address")), h("span", { class: "small muted mono" }, q)));
      results.firstElementChild!.addEventListener("click", () => choose({ name: q, detail: t("WebUntis address"), url: q }));
      return;
    }
    if (q.length < MIN_QUERY) {
      replace(results);
      return;
    }
    replace(results, h("div", { class: "small muted login-hint" }, t("Searching…")));
    try {
      const found = await ctx.api.schools(q);
      if (seq !== searchSeq) return; // a newer search is running
      replace(results, found.length ? found.map(schoolButton) : h("div", { class: "small muted login-hint" }, t("No school found. Try the town, or paste a WebUntis URL of your school.")));
    } catch (err) {
      if (seq !== searchSeq) return;
      replace(results, h("div", { class: "small login-hint bad" }, (err as Error).message));
    }
  };
  query.addEventListener("input", () => {
    showError(null);
    clearTimeout(timer);
    timer = setTimeout(() => void search(), SEARCH_DELAY_MS);
  });
  query.addEventListener("keydown", (ev) => {
    // Enter picks the only (or first) result instead of submitting.
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    clearTimeout(timer);
    const first = results.querySelector<HTMLButtonElement>(".login-result");
    if (first) first.click();
    else void search();
  });
  username.addEventListener("input", update);
  password.addEventListener("input", update);

  const form = h(
    "form",
    { class: "login", attrs: { novalidate: "" } },
    h("p", { class: "small muted" }, t("The app sets up the untis CLI for you (untis init). It tests the login first; your password goes straight to the CLI, which keeps it in its own config folder.")),
    h("label", { class: "login-label" }, t("School")),
    query,
    picked,
    results,
    h("label", { class: "login-label" }, t("Username"), username),
    h("label", { class: "login-label" }, t("Password"), password),
    error,
    h("div", { class: "dialog-actions" }, cancel, submit),
  );

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!chosen || submit.disabled) return;
    showError(null);
    submit.disabled = true;
    form.classList.add("busy");
    submit.lastElementChild!.textContent = t("Checking the login…");
    try {
      const { who } = await ctx.api.login({ url: chosen.url, username: username.value.trim(), password: password.value });
      ok = true;
      password.value = "";
      ctx.toasts.show("success", t("Logged in"), who ? t("Logged in as {who}.", { who }) : undefined, 4000);
      form.closest("dialog")?.close();
      void ctx.data.loadOverview(true);
      void ctx.data.loadStatus();
    } catch (err) {
      const e = err as Error & { kind?: string };
      // The CLI's own login message suggests command line options; the
      // dialog says it plainly instead.
      showError(e.kind === "login" ? t("WebUntis rejected the username or password.") : e.message);
      password.select();
    } finally {
      form.classList.remove("busy");
      submit.lastElementChild!.textContent = t("Log in");
      update();
    }
  });
  cancel.addEventListener("click", () => form.closest("dialog")?.close());

  update();
  const closed = openDialog(t("Log in to WebUntis"), form);
  query.focus();
  await closed;
  clearTimeout(timer);
  return ok;
}
