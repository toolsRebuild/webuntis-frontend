import type {
  Account,
  BackendEvent,
  Change,
  ErrorInfo,
  ErrorKind,
  Lookup,
  School,
  SettingsDocument,
  Snapshot,
  Status,
  UpdateStatus,
} from "./types";
import { pageToken } from "./token";

/** Where and how to reach untisd. */
export interface Connection {
  baseUrl: string;
  token: string;
  version?: string;
}

/** Browsers refuse more than this for all requests together that outlive their
 * page. Only the size of a single one is checked here. */
const maxKeepalive = 64 * 1024;

/** How long the desktop app waits before it connects again, in ms: first only
 * until the shell knows that untisd is gone, then like an EventSource. */
const reconnectFirst = 200;
const reconnectNext = 3_000;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err); // the shell rejects with a text
}

/** An error answered by the backend (or a failed request). */
export class ApiError extends Error implements ErrorInfo {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Resolves the backend connection: through the Tauri shell inside the
 * desktop app, from the page itself in the web edition (served by
 * `untisd -web`), or the fixed `untisd -dev` address while developing in a
 * browser. In a browser the token comes from the link untisd printed. lost is
 * the token of a connection that broke, see backend_info in the shell. */
export async function discoverConnection(lost?: string): Promise<Connection> {
  if ("__TAURI_INTERNALS__" in window) {
    const { invoke } = await import("@tauri-apps/api/core");
    const info = await invoke<{ port: number; token: string; version: string }>("backend_info", { lost });
    return { baseUrl: `http://127.0.0.1:${info.port}`, token: info.token, version: info.version };
  }
  const env = import.meta.env;
  if (env.PROD) {
    const token = pageToken();
    if (!token) throw new ApiError("unauthorized", "the page was opened without its token");
    return { baseUrl: location.origin, token };
  }
  return {
    baseUrl: (env.VITE_BACKEND_URL as string | undefined) ?? "http://127.0.0.1:47800",
    token: (env.VITE_BACKEND_TOKEN as string | undefined) ?? pageToken() ?? "",
  };
}

/** Typed client for the untisd HTTP API. */
export class ApiClient {
  /** Set while the desktop shell starts a crashed untisd again. */
  private away: Promise<void> | undefined;
  /** Ends the requests to an address that is no longer valid. */
  private left = new AbortController();

  constructor(private conn: Connection) {}

  /**
   * Asks the shell for the address of the untisd that runs now. It waits a while
   * if that is still the one we lost, which may be about to end.
   */
  private async findAgain(wait: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, wait));
    const conn = await discoverConnection(this.conn.token);
    if (conn.token === this.conn.token) return; // it was never gone
    this.conn = conn;
    this.left.abort();
    this.left = new AbortController();
  }

  /** With survive, the browser finishes the request even if the page is
   * closed right after it. */
  private async request<T>(method: string, path: string, body?: unknown, survive = false): Promise<T> {
    const json = body !== undefined ? JSON.stringify(body) : undefined;
    let res: Response;
    let signal: AbortSignal;
    try {
      // Another program could listen at the old address by now, and a login
      // holds a password. (Only then: a page that closes has no time to wait.)
      if (this.away) await this.away;
      signal = this.left.signal;
      res = await fetch(this.conn.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.conn.token}`,
          ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: json,
        keepalive: survive && new Blob([json ?? ""]).size <= maxKeepalive,
        signal,
      });
    } catch (err) {
      throw new ApiError("network", `backend not reachable: ${message(err)}`);
    }
    const data = await res.json().catch((err) => {
      if (res.ok) throw new ApiError("network", `backend not reachable: ${message(err)}`); // cut off
      return null;
    });
    if (signal.aborted) throw new ApiError("network", "backend not reachable: it was started again");
    if (!res.ok) {
      const e = (data as { error?: { kind?: ErrorKind; message?: string } } | null)?.error;
      throw new ApiError(e?.kind ?? "internal", e?.message ?? res.statusText, res.status);
    }
    return data as T;
  }

  status(): Promise<Status> {
    return this.request("GET", "/api/status");
  }

  snapshot(from: string, to: string, fresh = false): Promise<Snapshot> {
    const q = new URLSearchParams({ from, to, ...(fresh ? { fresh: "1" } : {}) });
    return this.request("GET", `/api/snapshot?${q}`);
  }

  overview(fresh = false): Promise<Snapshot> {
    return this.request("GET", `/api/overview${fresh ? "?fresh=1" : ""}`);
  }

  refresh(): Promise<{ snapshot: Snapshot; changes: Change[] }> {
    return this.request("POST", "/api/refresh");
  }

  who(code: string): Promise<Lookup[]> {
    return this.request("GET", `/api/who?code=${encodeURIComponent(code)}`);
  }

  getSettings(): Promise<SettingsDocument> {
    return this.request("GET", "/api/settings");
  }

  replaceSettings(doc: SettingsDocument): Promise<SettingsDocument> {
    return this.request("PUT", "/api/settings", doc);
  }

  patchSettings(patch: SettingsDocument): Promise<SettingsDocument> {
    return this.request("PATCH", "/api/settings", patch, true);
  }

  resetSettings(): Promise<SettingsDocument> {
    return this.request("DELETE", "/api/settings");
  }

  /** Liveness and version of the backend; needs no token. */
  health(): Promise<{ status: string; version: string }> {
    return this.request("GET", "/api/health");
  }

  /** The updater's state: whether a newer release exists and how far an
   * update is. */
  update(): Promise<UpdateStatus> {
    return this.request("GET", "/api/update");
  }

  /** Looks for a newer release now. */
  checkUpdate(): Promise<UpdateStatus> {
    return this.request("POST", "/api/update/check");
  }

  /** The update button: starts the download. Progress and the outcome
   * arrive as "update" events. */
  applyUpdate(): Promise<UpdateStatus> {
    return this.request("POST", "/api/update/apply");
  }

  /** Opens the release page in the system browser. */
  openUpdatePage(): Promise<UpdateStatus> {
    return this.request("POST", "/api/update/page");
  }

  /** Restarts the web edition into the version it just installed. */
  restartBackend(): Promise<UpdateStatus> {
    return this.request("POST", "/api/update/restart");
  }

  /** Schools matching a name or town, for the login (untis init --list). */
  schools(query: string): Promise<School[]> {
    return this.request("GET", `/api/setup/schools?q=${encodeURIComponent(query)}`);
  }

  /** Sets the untis CLI up with untis init and switches the data source to
   * it. The CLI tests the login before it saves anything. */
  login(account: Account): Promise<{ who: string }> {
    return this.request("POST", "/api/setup/login", account);
  }

  /**
   * Streams backend events. since is the id of the last change event this
   * page saw (on an earlier visit); the backend first sends the change
   * events published after it. Returns a function that closes the stream.
   *
   * A lost connection comes back on its own. In a browser EventSource sees to
   * that. The desktop shell starts a crashed untisd at a new address, so there
   * the page asks for it, which waits until that untisd is ready. All other
   * requests wait as well.
   */
  events(onEvent: (ev: BackendEvent) => void, onState?: (connected: boolean) => void, since?: string): () => void {
    const types: BackendEvent["type"][] = ["snapshot", "changes", "error", "settings", "provider", "update"];
    let source: EventSource;
    let stopped = false;
    let wait = reconnectFirst;
    const open = () => {
      let url = `${this.conn.baseUrl}/api/events?token=${encodeURIComponent(this.conn.token)}`;
      if (since) url += `&since=${encodeURIComponent(since)}`;
      source = new EventSource(url);
      for (const t of types) {
        source.addEventListener(t, (m: MessageEvent<string>) => {
          since = m.lastEventId || since; // a new EventSource does not know it
          try {
            const ev = JSON.parse(m.data) as BackendEvent;
            if (t === "changes" && m.lastEventId) ev.id = m.lastEventId;
            onEvent(ev);
          } catch {
            /* ignore malformed events */
          }
        });
      }
      source.onopen = () => {
        wait = reconnectFirst;
        onState?.(true);
      };
      source.onerror = (ev) => {
        if (ev instanceof MessageEvent) return; // untisd's own event "error"
        onState?.(false);
        if ("__TAURI_INTERNALS__" in window) void openAgain();
      };
    };
    const openAgain = async () => {
      source.close();
      this.away = this.findAgain(wait);
      wait = reconnectNext;
      try {
        await this.away;
      } catch {
        if (!stopped) location.reload(); // the shell gave up: the start screen says why
        return; // still away, so that no request goes to the old address
      }
      this.away = undefined;
      if (!stopped) open();
    };
    open();
    return () => {
      stopped = true;
      source.close();
    };
  }
}
