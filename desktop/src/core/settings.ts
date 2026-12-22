import type { ApiClient } from "./api/client";
import type { SettingsDocument } from "./api/types";
import { Signal, type ReadSignal, type Unsubscribe } from "./reactive";

/** Dot separated, e.g. "ui.theme.accent". A list of keys is taken as it is,
 * for keys that can contain a dot themselves, such as subject codes. */
export type Path = string | readonly string[];

const keysOf = (path: Path): readonly string[] => (typeof path === "string" ? path.split(".") : path);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Only finds what is stored: "constructor" or "__proto__" exist on every object. */
export function getPath(doc: unknown, path: Path): unknown {
  let cur = doc;
  for (const key of keysOf(path)) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Builds the nested merge patch {a: {b: value}} for "a.b". */
export function patchFor(path: Path, value: unknown): SettingsDocument {
  const keys = keysOf(path);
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
  const keys = keysOf(path);
  let cur = out as Record<string, unknown>;
  keys.slice(0, -1).forEach((k) => {
    if (!Object.hasOwn(cur, k) || typeof cur[k] !== "object" || cur[k] === null) cur[k] = {};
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
    out[k] = isObj(v) && isObj(cur) ? combinePatches(cur, v) : v;
  }
  return out;
}

/** Whether patch deletes something that next puts an object back into. One
 * patch cannot say both: the backend would merge into what is still there. */
function revives(patch: SettingsDocument, next: SettingsDocument): boolean {
  return Object.entries(next).some(([k, v]) => {
    const cur = patch[k];
    return isObj(v) && (cur === null || (isObj(cur) && revives(cur, v)));
  });
}

/**
 * Client-side view of the settings document stored by the backend.
 *
 * Writes are applied locally right away (so the UI reacts instantly) and
 * sent to the backend as merge patches, batched over a short delay.
 * Defaults are registered by the settings schemas; get() falls back to
 * them for every missing value.
 */
export class SettingsStore {
  private readonly doc = new Signal<SettingsDocument>({});
  private readonly defaults = new Map<string, unknown>();
  private pending: SettingsDocument = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> = Promise.resolve();

  constructor(private readonly api: ApiClient) {}

  async load(): Promise<void> {
    this.doc.set(await this.api.getSettings());
  }

  /** The raw document (without defaults). */
  get document(): ReadSignal<SettingsDocument> {
    return this.doc;
  }

  registerDefault(path: string, value: unknown): void {
    this.defaults.set(path, value);
  }

  defaultOf(path: string): unknown {
    return this.defaults.get(path);
  }

  /** Whether the user set a value (instead of using the default). */
  isSet(path: Path): boolean {
    return getPath(this.doc.get(), path) !== undefined;
  }

  get<T>(path: Path, fallback?: T): T {
    const v = getPath(this.doc.get(), path);
    if (v !== undefined) return v as T;
    if (typeof path === "string" && this.defaults.has(path)) return this.defaults.get(path) as T;
    return fallback as T;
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
    const patch = patchFor(path, value ?? null);
    if (revives(this.pending, patch)) void this.flush();
    this.pending = combinePatches(this.pending, patch);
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
    this.doc.set(await this.api.replaceSettings(doc));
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
