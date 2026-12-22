import { ApiError, type ApiClient } from "./api/client";
import type { SettingsDocument } from "./api/types";
import { Signal, type ReadSignal, type Unsubscribe } from "./reactive";

/** Dot separated, e.g. "ui.theme.accent". A list of keys is taken as it is,
 * for keys that can contain a dot themselves, such as subject codes. */
type Path = string | readonly string[];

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

/** array, object, string, number, boolean or null */
const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Whether a stored value can be used in the place of a default. */
type Check = (value: unknown) => boolean;

/** Whether patch deletes something that next puts an object back into. One
 * patch cannot say both: the backend would merge into what is still there. */
function revives(patch: SettingsDocument, next: SettingsDocument): boolean {
  return Object.entries(next).some(([k, v]) => {
    const cur = patch[k];
    return isObj(v) && (cur === null || (isObj(cur) && revives(cur, v)));
  });
}

/**
 * Whether the backend refused this very patch, for example because it is
 * larger than the limit. Sending it again cannot work. Everything else may
 * pass later: no answer at all, a restart, a full disk.
 */
const refused = (err: unknown): boolean => err instanceof ApiError && err.status === 400;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Changes single entries of a list, as `listEdit` in the backend does. */
export interface ListEdit {
  remove?: unknown[];
  prepend?: unknown[];
  append?: unknown[];
  /** The longest the list may get. The oldest entries are dropped. */
  keep?: number;
}

/** Entries are compared as JSON. The backend sorts the keys of what it stores,
 * so an entry can show up twice here until the settings are loaded again. */
export function editList(value: unknown, edit: ListEdit): unknown[] {
  const { remove = [], prepend = [], append = [], keep = Infinity } = edit;
  const drop = new Set([...remove, ...prepend, ...append].map((x) => JSON.stringify(x)));
  const rest = (Array.isArray(value) ? value : []).filter((x) => !drop.has(JSON.stringify(x)));
  const out = [...prepend, ...rest, ...append];
  return prepend.length > 0 ? out.slice(0, keep) : out.slice(Math.max(0, out.length - keep));
}

/**
 * Client-side view of the settings document stored by the backend.
 *
 * Writes are applied locally right away (so the UI reacts instantly) and
 * sent to the backend as merge patches, batched over a short delay. A batch
 * that could not be saved is kept and sent again, before any newer one.
 * Defaults are registered by the settings schemas; get() falls back to
 * them for every missing value.
 *
 * The document can come from a file somebody edited or imported. Values that
 * do not fit their setting are left out here, so no view has to expect them.
 */
export class SettingsStore {
  private readonly doc = new Signal<SettingsDocument>({});
  private readonly defaults = new Map<string, unknown>();
  private readonly checks = new Map<string, Check>();
  private readonly warned = new Set<string>();
  private pending: SettingsDocument = {};
  /** Batches that still have to be sent, oldest first. */
  private unsent: SettingsDocument[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending = false;
  private sent: Promise<void> = Promise.resolve();
  private retryDelay = 0;
  private edits = 0;
  private reloads = 0;
  /** Something changed elsewhere while own changes were waiting. */
  private outdated = false;
  private readonly failingSig = new Signal<string | null>(null);

  /** Called for a change that the backend refused for good and that is lost. */
  onRefused: ((reason: string) => void) | undefined;

  constructor(private readonly api: ApiClient) {}

  async load(): Promise<void> {
    this.doc.set(this.usable(await this.api.getSettings()));
  }

  /** Why the changes cannot be saved at the moment, or null. */
  get failing(): ReadSignal<string | null> {
    return this.failingSig;
  }

  /** The document without defaults and without values that do not fit. */
  get document(): ReadSignal<SettingsDocument> {
    return this.doc;
  }

  /** Without a check, a stored value has to be of the default's type. */
  registerDefault(path: string, value: unknown, check: Check = (v) => value === null || typeOf(v) === typeOf(value)): void {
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
  misfits(doc: SettingsDocument): string[] {
    const out = new Set<string>();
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

  defaultOf(path: string): unknown {
    return this.defaults.get(path);
  }

  /** Whether the user set a value (instead of using the default). */
  isSet(path: Path): boolean {
    return getPath(this.doc.get(), path) !== undefined;
  }

  get<T>(path: Path, fallback?: T): T {
    const v = getPath(this.doc.get(), path);
    // Defaults are found by their dotted key only.
    const key = typeof path === "string" ? path : undefined;
    const known = key !== undefined && this.defaults.has(key);
    // "state.*" has no schema, but its readers say what they expect.
    const fits = known || fallback === undefined || fallback === null || typeOf(v) === typeOf(fallback);
    if (v !== undefined && fits) return v as T;
    return (known ? this.defaults.get(key) : fallback) as T;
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
    this.edits++;
    this.doc.set(setPath(this.doc.get(), path, value));
    const patch = patchFor(path, value ?? null);
    if (revives(this.pending, patch)) void this.flush();
    this.pending = combinePatches(this.pending, patch);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 250);
  }

  /**
   * Changes entries of a list and leaves the others to whoever changed them:
   * set() would send the whole list and undo what another window has just
   * added. Two edits cannot be merged into one patch, so each is sent alone.
   */
  edit(path: Path, edit: ListEdit): void {
    this.edits++;
    this.doc.set(setPath(this.doc.get(), path, editList(getPath(this.doc.get(), path), edit)));
    void this.flush();
    this.pending = patchFor(path, { $edit: edit });
    void this.flush();
  }

  reset(path: Path): void {
    this.set(path, null);
  }

  /**
   * Sends pending changes to the backend. Resolves once nothing changed so
   * far is left to send and rejects when a save fails; the changes are then
   * kept and sent again later (see send()).
   */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (Object.keys(this.pending).length > 0) {
      this.unsent.push(this.pending);
      this.pending = {};
      this.retryDelay = 0; // the pause grows with the outage, not with every edit
    }
    if (!this.sending && this.unsent.length > 0) {
      this.sending = true;
      this.sent = this.send();
      // The batch timer and the unload handler do not wait for the result.
      this.sent.catch(() => undefined);
    }
    return this.sent;
  }

  /**
   * For a page that goes away: sends everything at once, because nothing runs
   * here any more when an answer arrives. If more than one batch waits, which
   * takes a slow backend, an older value can arrive last. Merging them would
   * not always be the same, see send(). The queue stays as it is, in case the
   * page lives on (the back button can bring it back).
   */
  sendAll(): void {
    clearTimeout(this.timer);
    const waiting = this.sending ? this.unsent.slice(1) : this.unsent; // the first one is on its way
    for (const patch of [...waiting, this.pending]) {
      if (Object.keys(patch).length > 0) this.api.patchSettings(patch).catch(() => undefined);
    }
    this.timer = setTimeout(() => void this.flush(), 250);
  }

  /**
   * Sends the waiting batches one after the other, in the order they were
   * made. One that fails stays at the front and is sent again after a growing
   * pause, so a failed save neither loses a change nor lets an older value of
   * this window overwrite a newer one. Batches stay separate because merging
   * two patches is not always the same as applying both.
   */
  private async send(): Promise<void> {
    try {
      for (let patch = this.unsent[0]; patch; patch = this.unsent[0]) {
        try {
          await this.api.patchSettings(patch);
        } catch (err) {
          if (!refused(err)) {
            // A change made during this attempt has not been tried yet.
            if (Object.keys(this.pending).length > 0) this.retryDelay = 0;
            this.retryDelay = Math.min(Math.max(this.retryDelay * 2, 2_000), 60_000);
            clearTimeout(this.timer);
            this.timer = setTimeout(() => void this.flush(), this.retryDelay);
            this.failingSig.set(message(err));
            throw err;
          }
          // It would hold back every later batch. Show what is really stored.
          this.outdated = true;
          this.onRefused?.(message(err));
        }
        this.unsent.shift();
        this.retryDelay = 0;
      }
      this.failingSig.set(null);
    } finally {
      this.sending = false;
    }
    if (this.outdated) void this.reload().catch(() => undefined); // the next event tries again
  }

  async replace(doc: SettingsDocument): Promise<void> {
    await this.flush();
    this.doc.set(this.usable(await this.api.replaceSettings(doc)));
  }

  async resetAll(): Promise<void> {
    await this.flush();
    this.doc.set(await this.api.resetSettings());
  }

  /**
   * Reloads after a change made elsewhere (e.g. another window). While own
   * changes wait to be sent it would hide them, so it waits for them.
   */
  async reload(): Promise<void> {
    this.outdated = true;
    if (this.unsaved()) return;
    const edits = this.edits;
    const run = ++this.reloads;
    const doc = await this.api.getSettings();
    if (run !== this.reloads) return; // a newer one is on its way
    if (edits !== this.edits) return this.reload(); // changed in the meantime
    this.outdated = false;
    this.doc.set(this.usable(doc));
  }

  private unsaved(): boolean {
    return Object.keys(this.pending).length > 0 || this.unsent.length > 0;
  }
}
