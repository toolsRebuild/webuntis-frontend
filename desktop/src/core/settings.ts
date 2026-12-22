import type { ApiClient } from "./api/client";
import type { SettingsDocument } from "./api/types";
import { Signal, type ReadSignal, type Unsubscribe } from "./reactive";

type Path = string; // dot separated, e.g. "ui.theme.accent"

export function getPath(doc: unknown, path: Path): unknown {
  let cur = doc;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Builds the nested merge patch {a: {b: value}} for "a.b". */
export function patchFor(path: Path, value: unknown): SettingsDocument {
  const keys = path.split(".");
  const root: SettingsDocument = {};
  let cur = root;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = value;
    else cur = cur[k] = {} as SettingsDocument;
  });
  return root;
}

function setPath(doc: SettingsDocument, path: Path, value: unknown): SettingsDocument {
  const out = structuredClone(doc);
  const keys = path.split(".");
  let cur = out as Record<string, unknown>;
  keys.slice(0, -1).forEach((k) => {
    if (typeof cur[k] !== "object" || cur[k] === null) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  });
  const last = keys[keys.length - 1];
  if (value === null || value === undefined) delete cur[last];
  else cur[last] = value;
  return out;
}

/** Merges merge patches; unlike applying them, null values are kept so
 * the backend still sees the deletion. */
function combinePatches(a: SettingsDocument, b: SettingsDocument): SettingsDocument {
  const out = structuredClone(a);
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    const isObj = (x: unknown) => !!x && typeof x === "object" && !Array.isArray(x);
    out[k] = isObj(v) && isObj(cur) ? combinePatches(cur as SettingsDocument, v as SettingsDocument) : v;
  }
  return out;
}

/** array, object, string, number, boolean or null */
const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Whether a stored value can be used in the place of a default. */
type Check = (value: unknown) => boolean;

/**
 * Client-side view of the settings document stored by the backend.
 *
 * Writes are applied locally right away (so the UI reacts instantly) and
 * sent to the backend as merge patches, batched over a short delay.
 * Defaults are registered by the settings schemas; get() falls back to
 * them for every missing value.
 *
 * The document can come from a file somebody edited or imported. Values that
 * do not fit their setting are left out here, so no view has to expect them.
 */
export class SettingsStore {
  private readonly doc = new Signal<SettingsDocument>({});
  private readonly defaults = new Map<Path, unknown>();
  private readonly checks = new Map<Path, Check>();
  private readonly warned = new Set<Path>();
  private pending: SettingsDocument = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> = Promise.resolve();

  constructor(private readonly api: ApiClient) {}

  async load(): Promise<void> {
    this.doc.set(this.usable(await this.api.getSettings()));
  }

  /** The document without defaults and without values that do not fit. */
  get document(): ReadSignal<SettingsDocument> {
    return this.doc;
  }

  /** Without a check, a stored value has to be of the default's type. */
  registerDefault(path: Path, value: unknown, check: Check = (v) => value === null || typeOf(v) === typeOf(value)): void {
    this.defaults.set(path, value);
    this.checks.set(path, check);
    const doc = this.doc.get();
    const checked = this.usable(doc);
    if (checked !== doc) this.doc.set(checked);
  }

  /**
   * The keys whose value in doc does not fit their setting, or the group above
   * them if that is no object, such as "filters" in {"filters": "MATH"}.
   */
  misfits(doc: SettingsDocument): Path[] {
    const out = new Set<Path>();
    for (const [path, check] of this.checks) {
      const keys = path.split(".");
      const groups = keys.slice(1).map((_, i) => keys.slice(0, i + 1).join("."));
      const broken = groups.find((g) => typeOf(getPath(doc, g)) !== "object");
      const value = getPath(doc, broken ?? path);
      if (value === undefined || (broken && value === null)) continue; // not set
      if (broken || !check(value)) out.add(broken ?? path);
    }
    return [...out];
  }

  /** The document without the values that do not fit their setting. */
  private usable(doc: SettingsDocument): SettingsDocument {
    let out = doc;
    for (const path of this.misfits(doc)) {
      if (!this.warned.has(path)) console.warn(`settings: ignoring the value of ${path}, it does not fit`, getPath(doc, path));
      this.warned.add(path); // every change reloads the document
      out = setPath(out, path, undefined);
    }
    return out;
  }

  defaultOf(path: Path): unknown {
    return this.defaults.get(path);
  }

  /** Whether the user set a value (instead of using the default). */
  isSet(path: Path): boolean {
    return getPath(this.doc.get(), path) !== undefined;
  }

  get<T>(path: Path, fallback?: T): T {
    const v = getPath(this.doc.get(), path);
    const known = this.defaults.has(path);
    // "state.*" has no schema, but its readers say what they expect.
    const fits = known || fallback === undefined || fallback === null || typeOf(v) === typeOf(fallback);
    if (v !== undefined && fits) return v as T;
    return (known ? this.defaults.get(path) : fallback) as T;
  }

  /** Calls fn with the value of path now and whenever it changes. */
  watch<T>(path: Path, fn: (value: T) => void, fallback?: T): Unsubscribe {
    let last: string | undefined;
    return this.doc.subscribe(() => {
      const v = this.get<T>(path, fallback);
      const key = JSON.stringify(v);
      if (key === last) return;
      last = key;
      fn(v);
    });
  }

  /** Sets a value; undefined or null resets it to its default. */
  set(path: Path, value: unknown): void {
    this.doc.set(setPath(this.doc.get(), path, value));
    this.pending = combinePatches(this.pending, patchFor(path, value ?? null));
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 250);
  }

  reset(path: Path): void {
    this.set(path, null);
  }

  /** Sends pending changes to the backend. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    const patch = this.pending;
    this.pending = {};
    if (Object.keys(patch).length === 0) return this.flushing;
    this.flushing = this.flushing.then(() => this.api.patchSettings(patch).then(() => undefined));
    return this.flushing;
  }

  async replace(doc: SettingsDocument): Promise<void> {
    await this.flush();
    this.doc.set(this.usable(await this.api.replaceSettings(doc)));
  }

  async resetAll(): Promise<void> {
    await this.flush();
    this.doc.set(await this.api.resetSettings());
  }

  /** Reloads after a change made elsewhere (e.g. another window). */
  async reload(): Promise<void> {
    if (Object.keys(this.pending).length === 0) await this.load();
  }
}
