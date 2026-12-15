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

/**
 * Never shared and never taken from a file: notification history,
 * done/read marks and the last page, and the data source. Switching that to
 * sample data would also make the lists drop the marks of the real account.
 */
const LOCAL_KEYS = ["state", "backend.provider"];

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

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

/** The document as Export and Copy JSON share it: without local data and machine settings. */
export function shareable(doc: SettingsDocument): SettingsDocument {
  const out = structuredClone(doc);
  dropLookalikes(out);
  for (const key of [...LOCAL_KEYS, ...MACHINE_KEYS]) put(out, key, undefined);
  return out;
}
