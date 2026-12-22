import type { SettingsStore } from "./settings";

/** How long closing the app may take when the backend does not answer. */
const maxWait = 1_000;

/** Sends the last changes and waits until they are saved, but not for long. */
export async function saveNow(settings: SettingsStore): Promise<void> {
  const saved = settings.flush().catch(() => undefined);
  await Promise.race([saved, new Promise((resolve) => setTimeout(resolve, maxWait))]);
}

/** Saves what was changed right before the page or the window is closed. */
export async function saveOnClose(settings: SettingsStore): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) {
    window.addEventListener("pagehide", () => settings.sendAll());
    return;
  }
  // A reload does not close the window. It would cancel a request that starts
  // only with pagehide, because keepalive is not available here.
  window.addEventListener("beforeunload", () => settings.sendAll());
  // Closing the window ends the backend too. The window waits for this handler,
  // but not longer than CLOSE_TIMEOUT of the shell.
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().onCloseRequested(() => saveNow(settings));
}
