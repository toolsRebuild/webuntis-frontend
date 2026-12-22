import { ApiError, type ApiClient } from "./api/client";
import type { Change, ErrorInfo, Snapshot, Status, UpdateStatus } from "./api/types";
import type { Bus } from "./bus";
import { Signal, type ReadSignal } from "./reactive";
import type { AppEvents } from "./app";

/**
 * Where the page remembers the id of the last change event it saw, so the
 * next visit gets the changes found while no window was open. Per browser
 * (or desktop webview), like the page itself.
 */
const LAST_CHANGE = "untis.lastChangeEvent";

function readLastChange(): string | undefined {
  try {
    return localStorage.getItem(LAST_CHANGE) ?? undefined;
  } catch {
    return undefined; // storage blocked (private mode): only live changes then
  }
}

function writeLastChange(id: string): void {
  try {
    localStorage.setItem(LAST_CHANGE, id);
  } catch {
    /* see readLastChange */
  }
}

/**
 * Holds the data the views render: the background-refreshed overview
 * (dashboard and list views) and on-demand windows (timetable weeks).
 */
export class DataService {
  private readonly overviewSig = new Signal<Snapshot | null>(null);
  private readonly statusSig = new Signal<Status | null>(null);
  private readonly loadingSig = new Signal(false);
  private readonly errorSig = new Signal<ErrorInfo | null>(null);
  private readonly connectedSig = new Signal(false);
  private readonly windows = new Map<string, Promise<Snapshot>>();
  /** Bumped whenever cached windows become stale; views re-query on it. */
  private readonly revisionSig = new Signal(0);
  // Loads of the overview can overlap (an event, the refresh button) and be
  // answered in any order. They are numbered as they start, so that an older
  // answer never replaces a newer one. A fresh one comes from WebUntis and only
  // counts as older than other fresh ones: untisd answers the rest from its
  // cache at once, however late they start.
  private started = 0;
  private shown = 0;
  private shownFresh = 0;
  private running = 0;

  constructor(
    private readonly api: ApiClient,
    private readonly bus: Bus<AppEvents>,
  ) {}

  get overview(): ReadSignal<Snapshot | null> {
    return this.overviewSig;
  }
  get status(): ReadSignal<Status | null> {
    return this.statusSig;
  }
  get loading(): ReadSignal<boolean> {
    return this.loadingSig;
  }
  get error(): ReadSignal<ErrorInfo | null> {
    return this.errorSig;
  }
  get connected(): ReadSignal<boolean> {
    return this.connectedSig;
  }
  get revision(): ReadSignal<number> {
    return this.revisionSig;
  }

  /** Starts listening to backend events and loads the first data. */
  start(): () => void {
    const stop = this.api.events(
      (ev) => {
        switch (ev.type) {
          case "snapshot":
            // Published after every successful background refresh, which also
            // moves lastRefresh/nextRefresh and clears lastError.
            this.invalidate();
            void this.loadOverview();
            void this.loadStatus();
            break;
          case "changes":
            // Remembered first: if showing the changes fails, they are not shown twice later.
            if (ev.id) writeLastChange(ev.id);
            this.bus.emit("changes", (ev.data as Change[]) ?? []);
            break;
          case "error":
            this.errorSig.set(ev.data as ErrorInfo);
            void this.loadStatus();
            break;
          case "provider":
            this.invalidate();
            // Answers still on their way can come from the old provider.
            this.shown = this.shownFresh = ++this.started;
            this.overviewSig.set(null);
            void this.loadStatus();
            break;
          case "settings":
            this.bus.emit("settings-changed", undefined);
            break;
          case "update":
            this.bus.emit("update", ev.data as UpdateStatus);
            break;
        }
      },
      (connected) => this.connectedSig.set(connected),
      readLastChange(),
    );
    void this.loadOverview();
    void this.loadStatus();
    return stop;
  }

  private invalidate(): void {
    this.windows.clear();
    this.revisionSig.update((n) => n + 1);
  }

  async loadStatus(): Promise<void> {
    try {
      this.statusSig.set(await this.api.status());
    } catch {
      /* status is informative only */
    }
  }

  private begin(): number {
    this.running++;
    this.loadingSig.set(true);
    return ++this.started;
  }

  private end(): void {
    this.running--;
    this.loadingSig.set(this.running > 0);
  }

  /** Whether to show the answer to load n: not if a newer one is shown. */
  private claim(n: number, fresh: boolean): boolean {
    if (n < (fresh ? this.shownFresh : this.shown)) return false;
    this.shown = Math.max(this.shown, n);
    if (fresh) this.shownFresh = n;
    return true;
  }

  async loadOverview(fresh = false): Promise<void> {
    const n = this.begin();
    try {
      const snap = await this.api.overview(fresh);
      if (!this.claim(n, fresh)) return;
      this.overviewSig.set(snap);
      this.errorSig.set(null);
    } catch (err) {
      if (this.claim(n, fresh)) this.errorSig.set(toErrorInfo(err));
    } finally {
      this.end();
    }
  }

  /** Refetches everything now (the refresh button). */
  async refresh(): Promise<Change[]> {
    const n = this.begin();
    try {
      const res = await this.api.refresh();
      this.invalidate();
      if (this.claim(n, true)) {
        this.overviewSig.set(res.snapshot);
        this.errorSig.set(null);
      }
      void this.loadStatus();
      return res.changes;
    } catch (err) {
      if (this.claim(n, true)) this.errorSig.set(toErrorInfo(err));
      throw err;
    } finally {
      this.end();
    }
  }

  /** Data for an arbitrary window, cached until the next refresh. */
  window(from: string, to: string): Promise<Snapshot> {
    const key = `${from}..${to}`;
    const cached = this.windows.get(key);
    if (cached) return cached;
    const p = this.api.snapshot(from, to);
    this.windows.set(key, p);
    p.catch(() => {
      // The entry may belong to a newer request by now, see invalidate().
      if (this.windows.get(key) === p) this.windows.delete(key);
    });
    return p;
  }

  who(code: string) {
    return this.api.who(code);
  }
}

export function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof ApiError) return { kind: err.kind, message: err.message };
  return { kind: "internal", message: err instanceof Error ? err.message : String(err) };
}
