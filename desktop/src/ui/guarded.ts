import type { AppContext } from "@/core/app";
import { h, replace } from "@/core/dom";

/**
 * Wraps a render function so that an error is shown in box instead of thrown.
 *
 * The shell only catches the first render of a page. Later ones run as signal
 * subscribers, where an error would end up in the log while the page keeps
 * its old content or an endless skeleton. The next render that works
 * replaces the message.
 */
export function guarded(ctx: AppContext, box: HTMLElement, text: string, render: () => void): () => void {
  return () => {
    try {
      render();
    } catch (err) {
      console.error(err);
      replace(box, h("div", { class: "muted small" }, ctx.i18n.t(text, { error: err instanceof Error ? err.message : String(err) })));
    }
  };
}
