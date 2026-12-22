import type { AppContext } from "@/core/app";
import { h, replace } from "@/core/dom";
import { icon } from "@/core/icons";
import { Scope } from "@/core/reactive";
import type { ErrorInfo } from "@/core/api/types";
import { openLogin } from "@/ui/login";
import { updateButton } from "./update";

/** Builds the application frame and swaps views on navigation. */
export function mountShell(root: HTMLElement, ctx: AppContext): void {
  const scope = new Scope();
  const content = h("main", { class: "content", attrs: { tabindex: "-1" } });
  const title = h("h1", { class: "topbar-title" });
  const banner = h("div", { class: "banner-slot" });

  const app = h(
    "div",
    { class: "app" },
    sidebar(ctx, scope),
    h("div", { class: "main" }, h("header", { class: "topbar" }, title, h("div", { class: "spacer" }), statusArea(ctx, scope)), settingsBanner(ctx, scope), banner, content),
    toasts(ctx, scope),
  );
  replace(root, app);

  scope.watch(ctx.data.error, (err) => replace(banner, err ? errorBanner(ctx, err) : null));

  let viewScope: Scope | null = null;
  let renderedPath: string | null = null;
  scope.watch(ctx.router.route, (route) => {
    const mod = ctx.modules.routeFor(route.path);
    if (!mod?.route) {
      const first = ctx.modules.all().find((m) => m.route && m.route.nav !== false);
      if (first?.route) ctx.router.navigate(first.route.path);
      return;
    }
    // A query-only change comes from setParams (timetable navigation, the
    // settings search). Re-mounting would rebuild the page, scroll it to the
    // top and drop focus, so the mounted view follows its params itself.
    if (route.path === renderedPath) return;
    renderedPath = route.path;
    viewScope?.dispose();
    viewScope = scope.child();
    title.textContent = ctx.i18n.t(mod.title);
    document.title = `${ctx.i18n.t(mod.title)} · Untis`;
    try {
      replace(content, mod.route.render(ctx, viewScope, route.params));
    } catch (err) {
      console.error(err);
      replace(content, h("div", { class: "empty" }, ctx.i18n.t("This view failed to render: {error}", { error: (err as Error).message })));
    }
    content.scrollTop = 0;
  });
}

function sidebar(ctx: AppContext, scope: Scope): HTMLElement {
  const nav = h("nav", { class: "nav" });
  const items = ctx.modules
    .all()
    .filter((m) => m.route && m.route.nav !== false)
    .map((m) =>
      h(
        "a",
        { class: "nav-item", href: `#${m.route!.path}`, dataset: { path: m.route!.path } },
        icon(m.icon, 18),
        h("span", { class: "nav-label" }),
      ),
    );
  replace(nav, items);
  // Labels follow the language setting.
  scope.watch(ctx.settings.document, () =>
    items.forEach((a) => {
      const label = ctx.i18n.t(ctx.modules.routeFor(a.dataset.path!)!.title);
      a.title = label;
      a.querySelector(".nav-label")!.textContent = label;
    }),
  );
  scope.watch(ctx.router.route, (r) => {
    for (const a of items) a.classList.toggle("active", a.dataset.path === r.path);
  });

  const collapse = h("button", { class: "icon-btn nav-collapse", title: ctx.i18n.t("Collapse sidebar"), attrs: { "aria-label": ctx.i18n.t("Collapse sidebar") } }, icon("menu"));
  const aside = h(
    "aside",
    { class: "sidebar" },
    h("div", { class: "brand" }, collapse, h("span", { class: "brand-name" }, "Untis")),
    nav,
    h("div", { class: "sidebar-foot" }, providerBadge(ctx, scope)),
  );
  scope.watch(ctx.settings.document, () => aside.classList.toggle("collapsed", ctx.settings.get("ui.sidebarCollapsed", false)));
  collapse.addEventListener("click", () => ctx.settings.set("ui.sidebarCollapsed", !ctx.settings.get("ui.sidebarCollapsed", false)));
  return aside;
}

function providerBadge(ctx: AppContext, scope: Scope): HTMLElement {
  const dot = h("span", { class: "dot" });
  const label = h("span", { class: "nav-label" });
  const el = h("div", { class: "provider-badge", title: ctx.i18n.t("Data source") }, dot, label);
  const render = () => {
    const provider = ctx.data.status.get()?.service.provider;
    const connected = ctx.data.connected.get();
    dot.className = `dot ${connected ? "ok" : "bad"}`;
    label.textContent = ctx.i18n.t(!connected ? "Backend offline" : provider === "cli" ? "untis CLI" : provider ? "Sample data" : "…");
  };
  scope.watch(ctx.data.status, render);
  scope.watch(ctx.data.connected, render);
  return el;
}

function statusArea(ctx: AppContext, scope: Scope): HTMLElement {
  const when = h("span", { class: "muted small" });
  const btn = h("button", { class: "icon-btn", title: ctx.i18n.t("Refresh now"), attrs: { "aria-label": ctx.i18n.t("Refresh now") } }, icon("refresh"));
  btn.addEventListener("click", async () => {
    try {
      const changes = ctx.display.visibleChanges(await ctx.data.refresh());
      ctx.toasts.show("success", ctx.i18n.t("Refreshed"), changes.length ? ctx.i18n.plural(changes.length, "{n} change detected", "{n} changes detected") : ctx.i18n.t("No changes"), 2500);
    } catch (err) {
      ctx.toasts.show("error", ctx.i18n.t("Refresh failed"), (err as Error).message);
    }
  });
  scope.watch(ctx.data.loading, (l) => btn.classList.toggle("spinning", l));
  const render = () => {
    const at = ctx.data.overview.get()?.meta.fetchedAt;
    when.textContent = at ? ctx.i18n.t("Updated {time}", { time: ctx.i18n.time(new Date(at).toTimeString().slice(0, 5)) }) : "";
  };
  scope.watch(ctx.data.overview, render);
  scope.watch(ctx.settings.document, render, false);
  scope.interval(render, 30_000);
  return h("div", { class: "topbar-status" }, updateButton(ctx, scope), loginButton(ctx, scope), when, btn);
}

/** "Log in" while the app shows sample data: the way to the real timetable. */
function loginButton(ctx: AppContext, scope: Scope): HTMLElement {
  const label = h("span");
  const btn = h("button", { type: "button", class: "btn primary login-btn", hidden: true }, icon("login", 16), label);
  btn.addEventListener("click", () => void openLogin(ctx));
  const render = () => {
    btn.hidden = ctx.data.status.get()?.service.provider !== "sample";
    label.textContent = ctx.i18n.t("Log in");
    btn.title = ctx.i18n.t("Log in to WebUntis to see your real timetable");
  };
  scope.watch(ctx.data.status, render);
  scope.watch(ctx.settings.document, render, false); // language
  return btn;
}

function errorBanner(ctx: AppContext, err: ErrorInfo): HTMLElement {
  const hints: Partial<Record<ErrorInfo["kind"], string>> = {
    config: "The untis CLI is not set up yet. Log in to WebUntis, or check the data source in the settings.",
    login: "WebUntis rejected the login. Log in again to update your credentials.",
    unreachable: "WebUntis could not be reached. Cached data is shown where available.",
    network: "The local backend is not reachable.",
  };
  return h(
    "div",
    { class: `banner banner-${err.kind === "unreachable" ? "warning" : "error"}` },
    icon("alert"),
    h("div", null, h("strong", null, ctx.i18n.t(hints[err.kind] ?? "Something went wrong.")), h("div", { class: "small muted" }, err.message)),
    h("div", { class: "spacer" }),
    err.kind === "config" || err.kind === "login"
      ? h("button", { class: "btn primary", onclick: () => void openLogin(ctx) }, icon("login", 16), ctx.i18n.t("Log in"))
      : null,
    h("button", { class: "btn", onclick: () => ctx.router.navigate("/settings") }, ctx.i18n.t("Settings")),
    h("button", { class: "btn", onclick: () => void ctx.data.loadOverview(true) }, ctx.i18n.t("Retry")),
  );
}

/** Says that the settings are gone and where the broken file is. */
function settingsBanner(ctx: AppContext, scope: Scope): HTMLElement {
  const slot = h("div", { class: "banner-slot" });
  let dismissed = false;
  const render = () => {
    const broken = ctx.data.status.get()?.settingsError;
    if (!broken || dismissed) return replace(slot);
    replace(
      slot,
      h(
        "div",
        { class: "banner banner-warning" },
        icon("alert"),
        h(
          "div",
          null,
          h("strong", null, ctx.i18n.t("Your settings file could not be read, so the app started with the default settings.")),
          h("div", { class: "small muted" }, ctx.i18n.t("The old file was kept as {file} ({error}).", { file: broken.file, error: broken.message })),
          h("div", { class: "small muted" }, ctx.i18n.t("To restore it, quit the app (web edition: stop untisd), repair the file and rename it back to settings.json.")),
        ),
        h("div", { class: "spacer" }),
        h("button", { class: "btn", onclick: () => { dismissed = true; render(); } }, ctx.i18n.t("Dismiss")),
      ),
    );
  };
  scope.watch(ctx.data.status, render);
  scope.watch(ctx.settings.document, render, false); // language
  return slot;
}

function toasts(ctx: AppContext, scope: Scope): HTMLElement {
  const box = h("div", { class: "toasts", attrs: { role: "status", "aria-live": "polite" } });
  scope.watch(ctx.toasts.items, (items) =>
    replace(
      box,
      items.map((t) =>
        h(
          "div",
          { class: `toast toast-${t.kind}` },
          h("div", { class: "toast-text" }, h("strong", null, t.title), t.body ? h("div", { class: "small" }, t.body) : null),
          h("button", { class: "icon-btn", onclick: () => ctx.toasts.dismiss(t.id), attrs: { "aria-label": ctx.i18n.t("Dismiss") } }, icon("close", 14)),
        ),
      ),
    ),
  );
  return box;
}
