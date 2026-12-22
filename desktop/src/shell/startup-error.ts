import { ApiError } from "@/core/api/client";
import { h } from "@/core/dom";

/** The screen shown instead of the app when it could not start. The
 * language setting is not loaded at that point, so it is English only.
 * The desktop shell reports its errors as plain strings. */
export function startupError(err: unknown): HTMLElement {
  const locked = err instanceof ApiError && err.kind === "unauthorized";
  return h(
    "div",
    { class: "splash" },
    h("strong", null, locked ? "This page is not linked to untisd" : "Could not reach the untis backend"),
    h("div", { class: "muted small" }, locked ? "Only the link that untisd opens can show your data. Open the address it printed in the terminal, or start it again." : err instanceof Error ? err.message : String(err)),
    locked ? null : h("div", { class: "muted small" }, "In a browser, start it with: cd backend && go run ./cmd/untisd -dev"),
    h("button", { class: "btn", onclick: () => void retry() }, "Retry"),
  );
}

/** The desktop shell has given untisd up when it reports an error, so it has
 * to start it again first. */
async function retry(): Promise<void> {
  if ("__TAURI_INTERNALS__" in window) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("retry_backend");
  }
  location.reload();
}
