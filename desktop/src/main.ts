import "./styles/base.css";
import { ApiClient, discoverConnection } from "./core/api/client";
import { linkToken } from "./core/api/token";
import { createApp, setupModules } from "./core/bootstrap";
import { h, replace } from "./core/dom";
import { saveOnClose } from "./core/save-on-close";
import { modules } from "./modules";
import { mountShell } from "./shell/shell";
import { startupError } from "./shell/startup-error";

async function boot(root: HTMLElement): Promise<void> {
  replace(root, h("div", { class: "splash" }, h("div", { class: "spinner" }), "Starting…"));
  const ctx = await createApp(new ApiClient(await discoverConnection()), modules);
  setupModules(ctx);
  mountShell(root, ctx);
  ctx.data.start();
  void ctx.update.load();
  await saveOnClose(ctx.settings);
}

// Pasting the link into an open tab only changes the hash, which loads nothing.
window.addEventListener("hashchange", () => {
  if (linkToken(location.hash)) location.reload();
});

const root = document.getElementById("app")!;
boot(root).catch((err: unknown) => {
  console.error(err);
  replace(root, startupError(err));
});
