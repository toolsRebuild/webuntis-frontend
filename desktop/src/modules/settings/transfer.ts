// What Export, Copy JSON and Import may carry between machines and people.
// Pure functions: they never change their arguments.
import type { SettingsDocument } from "@/core/api/types";
import { getPath } from "@/core/settings";

/**
 * Settings that belong to this machine: untisd runs `binary` with
 * `extraArgs` and points the CLI at these config and credentials files.
 * Shared, they leak local paths; imported, they can run any program.
 */
const MACHINE_FIELDS = ["binary", "extraArgs", "configPath", "envPath"];
const MACHINE_KEYS = MACHINE_FIELDS.map((f) => `backend.cli.${f}`);

/** Arbitrary CSS can hide or fake parts of the app. */
const CSS_KEY = "ui.theme.customCss";

/**
 * Never shared and never taken from a file: notification history,
 * done/read marks and the last page, and the data source.
 */
const LOCAL_KEYS = ["state", "backend.provider"];

export interface RiskyChange {
  key: string;
  /** The file's value. */
  value: unknown;
}

type Obj = Record<string, unknown>;
type DefaultOf = (key: string) => unknown;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Folds case the way Go's encoding/json does, including the long s (U+017F) and the Kelvin sign (U+212A). */
const fold = (key: string) => key.toUpperCase().toLowerCase();

/** Sets path in doc in place; undefined removes it. */
function put(doc: SettingsDocument, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop()!;
  let cur = doc as Obj;
  for (const k of keys) {
    if (!isObj(cur[k])) {
      if (value === undefined) return;
      cur[k] = {};
    }
    cur = cur[k] as Obj;
  }
  if (value === undefined) delete cur[last];
  else cur[last] = structuredClone(value);
}

/**
 * Removes other spellings of the machine settings in place. untisd matches
 * the names below "backend" without regard to case, so "CLI" or "Binary"
 * would work there while every check by exact name misses them.
 */
function dropLookalikes(doc: SettingsDocument): void {
  const drop = (obj: unknown, names: string[]) => {
    if (!isObj(obj)) return;
    for (const k of Object.keys(obj)) if (names.some((n) => k !== n && fold(k) === fold(n))) delete obj[k];
  };
  drop(doc.backend, ["cli", "provider"]);
  drop(getPath(doc, "backend.cli"), MACHINE_FIELDS);
}

/** Removes null values in place. They mean "not set", but reading one back yields null. */
function dropNulls(obj: Obj): void {
  for (const [k, v] of Object.entries(obj)) {
    if (v === null) delete obj[k];
    else if (isObj(v)) dropNulls(v);
  }
}

/** The document as Export and Copy JSON share it: without local data and machine settings. */
export function shareable(doc: SettingsDocument): SettingsDocument {
  const out = structuredClone(doc);
  dropLookalikes(out);
  for (const key of [...LOCAL_KEYS, ...MACHINE_KEYS]) put(out, key, undefined);
  return out;
}

/** The document without some settings. */
export function withoutKeys(doc: SettingsDocument, keys: string[]): SettingsDocument {
  const out = structuredClone(doc);
  for (const key of keys) put(out, key, undefined);
  return out;
}

/** The changes a file would make that need the user's consent. */
export function riskyChanges(current: SettingsDocument, file: SettingsDocument, defaultOf: DefaultOf): RiskyChange[] {
  return [...MACHINE_KEYS, CSS_KEY]
    .map((key) => ({ key, value: getPath(file, key) }))
    .filter(({ key, value }) => {
      if (value === undefined || value === null) return false;
      if (key === CSS_KEY && value === "") return false; // no stylesheet: nothing to warn about
      return !same(value, getPath(current, key) ?? defaultOf(key));
    });
}

/**
 * The document to store when importing file over current. The file replaces
 * the settings, except that
 * - local data and the data source stay as they are;
 * - machine settings the file does not have stay, since exports lack them;
 * - risky changes are only taken when their key is in accepted.
 */
export function applyImport(current: SettingsDocument, file: SettingsDocument, accepted: string[], defaultOf: DefaultOf): SettingsDocument {
  const out = structuredClone(file);
  dropLookalikes(out);
  dropNulls(out);
  for (const key of LOCAL_KEYS) put(out, key, getPath(current, key));
  for (const key of MACHINE_KEYS) if ((getPath(file, key) ?? null) === null) put(out, key, getPath(current, key));
  for (const { key } of riskyChanges(current, file, defaultOf)) if (!accepted.includes(key)) put(out, key, getPath(current, key));
  return out;
}

/** How many settings differ between two documents, with defaults applied. */
export function countChanges(a: SettingsDocument, b: SettingsDocument, defaultOf: DefaultOf): number {
  const leaves = (v: unknown, path: string, out: Map<string, unknown>): Map<string, unknown> => {
    if (!isObj(v)) return out.set(path, v);
    for (const [k, x] of Object.entries(v)) {
      const key = k.replace(/[\\.]/g, "\\$&"); // the subject "D.LK" is not "LK" in "D"
      leaves(x, path ? `${path}.${key}` : key, out);
    }
    return out;
  };
  const [before, after] = [a, b].map((doc) => leaves(doc, "", new Map()));
  const paths = new Set([...before.keys(), ...after.keys()]);
  paths.delete("$version"); // the document's format, not a setting
  return [...paths].filter((p) => !same(before.get(p) ?? defaultOf(p), after.get(p) ?? defaultOf(p))).length;
}

/** A value as text, with invisible and text-reordering characters spelled out. */
export function display(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.replace(/[^\P{C}\n\t]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}
