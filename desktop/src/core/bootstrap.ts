import type { ApiClient } from "./api/client";
import { createBus, type AppContext } from "./app";
import { DataService } from "./data";
import { Display } from "./display";
import { I18n } from "./i18n";
import { registerTranslations } from "@/i18n";
import { ModuleRegistry, type ModuleDef } from "./module";
import { Router } from "./router";
import { registerDefaults } from "./schema";
import { SettingsStore } from "./settings";
import { Toasts } from "./toasts";
import { UpdateService } from "./update";

/**
 * Wires all services together, registers the modules and loads the
 * settings. Used by main.ts and by the tests, so both run the same code.
 */
export async function createApp(api: ApiClient, modules: ModuleDef[]): Promise<AppContext> {
  registerTranslations();
  const bus = createBus();
  const settings = new SettingsStore(api);
  const ctx: AppContext = {
    api,
    bus,
    settings,
    data: new DataService(api, bus),
    router: new Router(),
    modules: new ModuleRegistry(),
    toasts: new Toasts(),
    display: new Display(settings),
    i18n: new I18n(settings),
    update: new UpdateService(api, bus),
  };
  ctx.modules.register(...modules);
  registerDefaults(ctx);
  await settings.load();
  bus.on("settings-changed", () => void settings.reload());
  // The views show a change before it is saved, so tell when that fails, for
  // as long as it does.
  let warning: number | undefined;
  let last = "";
  settings.failing.subscribe((reason) => {
    if (reason !== null) {
      // With a full disk each attempt names another temporary file. That is no
      // news, and screen readers would read it out again.
      const same = reason.replace(/\d+/g, "") === last.replace(/\d+/g, "");
      if (warning !== undefined && !same) ctx.toasts.update(warning, reason);
      last = reason;
      warning ??= ctx.toasts.show("warning", ctx.i18n.t("Settings could not be saved, trying again"), reason, 0);
      return;
    }
    if (warning !== undefined) ctx.toasts.dismiss(warning);
    warning = undefined;
  });
  settings.onRefused = (reason) => ctx.toasts.show("error", ctx.i18n.t("A settings change was rejected and not saved"), reason);
  ctx.data.connected.subscribe((connected) => {
    if (!connected) return;
    void ctx.update.load(); // again after a crash: a new untisd knows nothing of a running download
    settings.flush().catch(() => undefined);
    settings.reload().catch(() => undefined); // another window may have changed something meanwhile
  });
  return ctx;
}

/** Runs the modules' setup hooks; returns a function undoing them. */
export function setupModules(ctx: AppContext): () => void {
  const cleanups = ctx.modules.all().map((m) => m.setup?.(ctx));
  return () => cleanups.forEach((c) => c?.());
}
