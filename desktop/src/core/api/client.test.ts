import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, discoverConnection } from "./client";

const client = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "tok" });

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("ApiClient", () => {
  it("sends the token and builds query strings", async () => {
    const fetch = mockFetch(200, { meta: {} });
    await client.snapshot("2026-10-05", "2026-10-09", true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:1/api/snapshot?from=2026-10-05&to=2026-10-09&fresh=1");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("sends JSON bodies for settings patches", async () => {
    const fetch = mockFetch(200, {});
    await client.patchSettings({ ui: { theme: "dark" } });
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe('{"ui":{"theme":"dark"}}');
  });

  it("lets a settings patch outlive the page unless it is too large", async () => {
    const fetch = mockFetch(200, {});
    const keepalive = async (c: ApiClient, patch: Record<string, unknown>) => {
      await c.patchSettings(patch);
      return (fetch.mock.lastCall as unknown as [string, RequestInit])[1].keepalive;
    };
    const web = new ApiClient({ baseUrl: location.origin, token: "tok" });
    expect(await keepalive(web, { a: 1 })).toBe(true);
    expect(await keepalive(web, { a: "ü".repeat(40_000) })).toBe(false); // 80 kB
    expect(await keepalive(client, { a: 1 })).toBe(true); // the desktop app, for a reload
    await web.getSettings();
    expect((fetch.mock.lastCall as unknown as [string, RequestInit])[1].keepalive).toBe(false);
  });

  it("streams events from the id it saw last and passes on the change ids", () => {
    const sources: { url: string; listeners: Record<string, (m: MessageEvent<string>) => void> }[] = [];
    vi.stubGlobal(
      "EventSource",
      class {
        listeners: Record<string, (m: MessageEvent<string>) => void> = {};
        constructor(readonly url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
          this.listeners[type] = fn;
        }
        close() {}
      },
    );
    const seen: unknown[] = [];
    client.events((ev) => seen.push(ev), undefined, "1763370000000007");
    expect(sources[0].url).toBe("http://127.0.0.1:1/api/events?token=tok&since=1763370000000007");

    const send = (type: string, id: string) => sources[0].listeners[type]({ data: JSON.stringify({ type, at: "" }), lastEventId: id } as MessageEvent<string>);
    send("changes", "1763370000000008");
    send("snapshot", "1763370000000008"); // EventSource keeps the last id on every later event
    expect(seen).toEqual([{ type: "changes", at: "", id: "1763370000000008" }, { type: "snapshot", at: "" }]);

    client.events(() => {}); // no id yet: no since
    expect(sources[1].url).toBe("http://127.0.0.1:1/api/events?token=tok");
  });

  describe("in the desktop app", () => {
    class Source {
      static all: Source[] = [];
      listeners: Record<string, (m: MessageEvent<string>) => void> = {};
      onopen = () => {};
      onerror: (ev?: Event) => void = () => {};
      close = vi.fn();
      constructor(readonly url: string) {
        Source.all.push(this);
      }
      addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
        this.listeners[type] = fn;
      }
    }
    const reload = vi.fn();
    const shell = vi.fn();
    beforeEach(() => {
      vi.useFakeTimers();
      Source.all = [];
      reload.mockClear();
      shell.mockReset().mockResolvedValue({ port: 2, token: "new", version: "dev" });
      vi.stubGlobal("EventSource", Source);
      vi.stubGlobal("location", { reload });
      vi.stubGlobal("__TAURI_INTERNALS__", { invoke: shell });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const start = () => new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" }).events(() => {});
    const pass = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.dynamicImportSettled(); // the API of Tauri, which takes real time
      await vi.advanceTimersByTimeAsync(0);
    };
    const urls = () => Source.all.map((s) => s.url.replace("/api/events", ""));

    it("goes on at the new address when untisd was started again", async () => {
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      const states: boolean[] = [];
      app.events(() => {}, (connected) => states.push(connected));
      const first = Source.all[0];
      first.onopen();
      first.listeners.changes({ data: "{}", lastEventId: "7" } as MessageEvent<string>);

      let ready: (info: unknown) => void = () => {};
      shell.mockReturnValue(new Promise((resolve) => (ready = resolve)));
      first.onerror();
      expect(first.close).toHaveBeenCalled(); // it would send the token to the old address again
      expect(shell).not.toHaveBeenCalled(); // the shell may not know yet
      await pass(200);
      expect(shell).toHaveBeenCalledTimes(1);
      await pass(10_000);
      expect(Source.all).toHaveLength(1); // not before untisd is ready
      ready({ port: 2, token: "new", version: "dev" });
      await pass(0);
      Source.all[1].onopen();
      expect(urls()).toEqual(["http://127.0.0.1:1?token=old", "http://127.0.0.1:2?token=new&since=7"]);
      expect(states).toEqual([true, false, true]);

      const fetch = mockFetch(200, {});
      await app.status(); // and so do the requests
      expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:2/api/status", expect.objectContaining({ headers: { Authorization: "Bearer new" } }));
      expect(reload).not.toHaveBeenCalled();
    });

    it("stays connected when untisd reports an error", async () => {
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      const got: unknown[] = [];
      app.events((ev) => got.push(ev), (connected) => got.push(connected));
      const event = new MessageEvent<string>("error", { data: '{"type":"error"}' });
      Source.all[0].listeners.error(event); // the browser calls both
      Source.all[0].onerror(event);
      await pass(5_000);
      expect(got).toEqual([{ type: "error" }]);
      expect(Source.all[0].close).not.toHaveBeenCalled();
    });

    it("does not try again and again without a pause", async () => {
      start();
      Source.all[0].onerror();
      await pass(200);
      Source.all[1].onerror();
      await pass(2_900);
      expect(Source.all).toHaveLength(2);
      await pass(100);
      Source.all[2].onopen(); // the next one is a new loss
      Source.all[2].onerror();
      await pass(200);
      expect(Source.all).toHaveLength(4);
    });

    it("shows the start screen when the shell gave up", async () => {
      shell.mockRejectedValue("untisd keeps stopping");
      start();
      Source.all[0].onerror();
      await pass(200);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(Source.all).toHaveLength(1);
    });

    it("sends nothing to the old address while untisd is away", async () => {
      let ready: (info: unknown) => void = () => {};
      shell.mockReturnValue(new Promise((resolve) => (ready = resolve)));
      const fetch = mockFetch(200, { who: "" });
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      app.events(() => {});
      Source.all[0].onerror();
      const login = app.login({ password: "made-up" } as never);
      await pass(5_000);
      expect(fetch).not.toHaveBeenCalled(); // any program could listen there
      ready({ port: 2, token: "new", version: "dev" });
      await login;
      expect((fetch.mock.lastCall as unknown as [string])[0]).toBe("http://127.0.0.1:2/api/setup/login");
    });

    it("gives up a request that the old address never answers", async () => {
      const fetch = vi.fn((_: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
      vi.stubGlobal("fetch", fetch);
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      app.events(() => {});
      const failed = app.status().catch((err) => err.kind);
      Source.all[0].onerror();
      await pass(200);
      expect(await failed).toBe("network");
    });

    it("does not take half an answer of the old address for a success", async () => {
      let end: () => void = () => {};
      vi.stubGlobal("fetch", async () => ({ ok: true, json: () => new Promise((_, reject) => (end = () => reject(new Error("cut off")))) }));
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      app.events(() => {});
      const failed = app.status().catch((err) => err.kind);
      Source.all[0].onerror();
      await pass(200);
      end();
      expect(await failed).toBe("network");
    });

    it("leaves requests alone when untisd was never gone", async () => {
      shell.mockResolvedValue({ port: 1, token: "old", version: "dev" });
      let signal: AbortSignal | null | undefined;
      vi.stubGlobal("fetch", (_: string, init: RequestInit) => ((signal = init.signal), new Promise(() => {})));
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      app.events(() => {});
      void app.refresh();
      Source.all[0].onerror();
      await pass(200);
      expect(Source.all).toHaveLength(2);
      expect(signal?.aborted).toBe(false);
    });

    it("sends nothing any more when the shell gave up", async () => {
      shell.mockRejectedValue("untisd keeps stopping");
      const fetch = mockFetch(200, {});
      const app = new ApiClient({ baseUrl: "http://127.0.0.1:1", token: "old" });
      app.events(() => {});
      Source.all[0].onerror();
      await pass(200);
      expect((await app.status().catch((err) => err)).message).toBe("backend not reachable: untisd keeps stopping");
      expect(fetch).not.toHaveBeenCalled();
    });

    it("stays closed", async () => {
      const stop = start();
      Source.all[0].onerror();
      stop();
      await pass(5_000);
      expect(Source.all).toHaveLength(1);
    });

    it("leaves it to EventSource in a browser", async () => {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
      start();
      Source.all[0].onerror();
      await pass(5_000);
      expect(Source.all[0].close).not.toHaveBeenCalled();
      expect(Source.all).toHaveLength(1);
    });
  });

  it("does not take an answer that was cut off for a success", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: () => Promise.reject(new Error("cut off")) }));
    expect(await client.status().catch((err) => err.message)).toBe("backend not reachable: cut off");
  });

  it("keeps the status of an error without a JSON body", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 502, statusText: "Bad Gateway", json: () => Promise.reject(new Error("no JSON")) }));
    expect(await client.status().catch((err) => [err.message, err.status])).toEqual(["Bad Gateway", 502]);
  });

  it("turns error bodies into ApiErrors", async () => {
    mockFetch(403, { error: { kind: "login", message: "bad password" } });
    const err = await client.overview().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect([err.kind, err.message, err.status]).toEqual(["login", "bad password", 403]);
  });

  it("reports an unreachable backend as a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("refused"))));
    const err = await client.status().catch((e) => e);
    expect(err.kind).toBe("network");
  });

  it("encodes lookup codes", async () => {
    const fetch = mockFetch(200, []);
    await client.who("R 1/2");
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toContain("code=R%201%2F2");
  });
});

describe("discoverConnection", () => {
  it("uses the dev backend outside of Tauri", async () => {
    expect(await discoverConnection()).toEqual({ baseUrl: "http://127.0.0.1:47800", token: "" }); // refused: no guessable token
  });

  it("uses the token of the link untisd -dev printed", async () => {
    history.replaceState(null, "", "/#token=linked");
    expect(await discoverConnection()).toEqual({ baseUrl: "http://127.0.0.1:47800", token: "linked" });
    localStorage.clear();
  });

  it("uses the serving backend in the web edition", async () => {
    vi.stubEnv("PROD", true);
    expect(await discoverConnection().catch((e) => e.kind)).toBe("unauthorized");
    history.replaceState(null, "", "/#token=web-tok");
    expect(await discoverConnection()).toEqual({ baseUrl: location.origin, token: "web-tok" });
    expect(await discoverConnection()).toEqual({ baseUrl: location.origin, token: "web-tok" }); // after a reload
    localStorage.clear();
    vi.unstubAllEnvs();
  });
});
