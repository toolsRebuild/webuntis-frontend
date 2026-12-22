import type { SettingsDocument } from "@/core/api/types";
import type { AppContext } from "@/core/app";
import { h } from "@/core/dom";
import { collectSections } from "@/core/schema";
import { getPath } from "@/core/settings";
import { openDialog } from "@/ui/dialog";
import { applyImport, countChanges, display, riskyChanges, withoutKeys } from "./transfer";

/**
 * Shows what importing file would change and asks for consent. Resolves to
 * the document to store, or null when the user cancels. Changes that can
 * run programs or restyle the app are listed one by one, off unless ticked.
 */
export async function confirmImport(ctx: AppContext, name: string, content: SettingsDocument): Promise<SettingsDocument | null> {
  const { i18n, settings } = ctx;
  const t = i18n.t.bind(i18n);
  const defaultOf = (key: string) => settings.defaultOf(key);
  const current = settings.document.get();
  // null means "not set" and is not worth a word.
  const misfits = settings.misfits(content).filter((key) => getPath(content, key) !== null);
  const file = withoutKeys(content, misfits);
  const risky = riskyChanges(current, file, defaultOf);

  const fields = collectSections(ctx).flatMap((s) => s.fields);
  const label = (key: string) => t(fields.find((f) => f.key === key)?.label ?? key);

  // With the key, which can be looked up in the file and is never ambiguous.
  const labelWithKey = (key: string) => (label(key) === key ? key : `${label(key)} (${key})`);

  let confirmed = false;
  const summary = h("p", { attrs: { role: "status" } });
  const boxes = risky.map((r) => h("input", { type: "checkbox", value: r.key, onchange: () => update() }));
  const accepted = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const update = () => {
    const n = countChanges(current, applyImport(current, file, accepted(), defaultOf), defaultOf);
    summary.textContent = i18n.plural(n, "{n} setting changes. Settings the file does not contain go back to their default.", "{n} settings change. Settings the file does not contain go back to their default.");
  };
  update();
  const close = (ev: Event) => (ev.currentTarget as HTMLElement).closest("dialog")?.close();
  await openDialog(
    t("Import settings"),
    h(
      "div",
      { class: "import-dialog" },
      h("p", null, h("strong", null, name)),
      summary,
      h("p", { class: "small muted" }, t("Your data source, notification history and done and read marks are not taken from the file.")),
      misfits.length ? h("p", { class: "import-misfits small" }, t("These go back to their default, because their value in the file does not fit: {settings}", { settings: misfits.map(labelWithKey).join(", ") })) : null,
      risky.length
        ? h(
            "div",
            { class: "import-risky" },
            h("p", null, t("The file also wants to change these. They can run programs on this computer or change what the app shows. Only tick what you want and trust.")),
            risky.map((r, i) => h("div", null, h("label", { class: "row-inline" }, boxes[i], label(r.key)), h("pre", null, display(r.value) || t("(empty)")))),
          )
        : null,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: close }, t("Cancel")),
        h("button", { type: "button", class: "btn primary", onclick: (ev: Event) => { confirmed = true; close(ev); } }, t("Import")),
      ),
    ),
  );
  // Read again: a notification may have been logged while the dialog was open.
  return confirmed ? applyImport(settings.document.get(), file, accepted(), defaultOf) : null;
}
