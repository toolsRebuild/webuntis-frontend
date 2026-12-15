import { ApiError } from "@/core/api/client";
import { h } from "@/core/dom";

/** The screen shown instead of the app when it could not start. The
 * language setting is not loaded at that point, so it is English only. */
export function startupError(err: Error): HTMLElement {
  const locked = err instanceof ApiError && err.kind === "unauthorized";
  return h(
    "div",
    { class: "splash" },
    h("strong", null, locked ? "This page is not linked to untisd" : "Could not reach the untis backend"),
    h("div", { class: "muted small" }, locked ? "Only the link that untisd opens can show your data. Open the address it printed in the terminal, or start it again." : err.message),
    locked ? null : h("div", { class: "muted small" }, "In a browser, start it with: cd backend && go run ./cmd/untisd -dev"),
    h("button", { class: "btn", onclick: () => location.reload() }, "Retry"),
  );
}
