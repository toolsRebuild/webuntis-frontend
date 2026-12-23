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
  // cache at once, however late they start. That is not true once the days to
  // load have changed, see windowMoved() and show().
  private started = 0;
  private shown = 0;
  private shownFresh = 0;
  private failed = 0;
  private moved = 0;
  private switched = 0;
  private source?: string;
  private running = 0;
  /** The days of the last overview, also after the data source has changed. */
  private lastDays?: Partial<Snapshot["meta"]>;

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
    let lost = false;
    const stop = this.api.events(
      (ev) => {
        switch (ev.type) {
          case "snapshot":
            // Published after every successful background refresh, which also
            // moves lastRefresh/nextRefresh and clears lastError.
            this.invalidate();
            this.windowMoved(ev.data as Partial<Snapshot["meta"]> | undefined);
            void this.loadOverview();
            void this.loadStatus();
            break;
          case "changes":
            // Remembered first: if showing the changes fails, they are not shown twice later.
            if (ev.id) writeLastChange(ev.id);
            this.bus.emit("changes", { list: (ev.data as Change[]) ?? [], at: ev.at, id: ev.id });
            break;
          case "error":
            this.errorSig.set(ev.data as ErrorInfo);
            void this.loadStatus();
            break;
          case "provider":
            this.invalidate();
            // Answers still on their way can come from the old source or, as
            // untisd starts those loads over, from the new one: see show().
            this.shown = this.shownFresh = 0;
            this.switched = ++this.started;
            this.source = (ev.data as { provider?: string } | undefined)?.provider;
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
      (connected) => {
        this.connectedSig.set(connected);
        // untisd may be a new process, whose first refresh came too early for
        // this page, and errors from the time without it no longer apply.
        if (connected && lost) {
          this.invalidate();
          void this.loadOverview();
          void this.loadStatus();
        }
        lost = !connected;
      },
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

  /**
   * After a change of the days to load, or at midnight: a load that started
   * before may have asked for the old days, so why it fails is of no interest.
   */
  private windowMoved(now: Partial<Snapshot["meta"]> | undefined): void {
    if (!now) return;
    if (!sameDays(now, this.lastDays)) this.moved = ++this.started;
    this.lastDays = now;
  }

  private outdated(n: number, fresh: boolean): boolean {
    return n < (fresh ? this.shownFresh : this.shown);
  }

  /** Shows the answer to load n, unless a newer one is there. */
  private show(n: number, fresh: boolean, snap: Snapshot): void {
    if (this.outdated(n, fresh)) return;
    if (n < this.switched && snap.meta.provider !== this.source) return; // of the old source
    const now = this.overviewSig.get()?.meta;
    if (n < this.shown && now && !sameDays(snap.meta, now)) return; // for the old days
    this.shown = Math.max(this.shown, n);
    if (fresh) this.shownFresh = n;
    this.lastDays = snap.meta;
    this.overviewSig.set(snap);
    if (n > this.failed) this.errorSig.set(null);
  }

  /**
   * Shows why load n failed, unless a newer one has failed or was shown. Older
   * data may still arrive and is shown then.
   */
  private fail(n: number, fresh: boolean, err: unknown): void {
    if (this.outdated(n, fresh) || n < this.moved || n < this.failed) return;
    this.failed = n;
    this.errorSig.set(toErrorInfo(err));
  }

  async loadOverview(fresh = false): Promise<void> {
    const n = this.begin();
    try {
      this.show(n, fresh, await this.api.overview(fresh));
    } catch (err) {
      this.fail(n, fresh, err);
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
      this.show(n, true, res.snapshot);
      void this.loadStatus();
      return res.changes;
    } catch (err) {
      this.fail(n, true, err);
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

function sameDays(a: Partial<Snapshot["meta"]>, b: Partial<Snapshot["meta"]> | undefined): boolean {
  return a.from === b?.from && a.to === b?.to;
}

export function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof ApiError) return { kind: err.kind, message: err.message };
  return { kind: "internal", message: err instanceof Error ? err.message : String(err) };
}
