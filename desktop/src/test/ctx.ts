// A real AppContext (built by createApp) wired to a fake API, for tests.
import { vi } from "vitest";
import type { ApiClient } from "@/core/api/client";
import type { Snapshot } from "@/core/api/types";
import type { AppContext } from "@/core/app";
import { createApp } from "@/core/bootstrap";
import type { ModuleDef } from "@/core/module";

export function fakeApi(snap: Snapshot, settings: Record<string, unknown> = {}): ApiClient {
  return {
    getSettings: vi.fn(async () => structuredClone(settings)),
    patchSettings: vi.fn(async () => ({})),
    replaceSettings: vi.fn(async (doc: unknown) => doc),
    resetSettings: vi.fn(async () => ({})),
    snapshot: vi.fn(async () => snap),
    overview: vi.fn(async () => snap),
    refresh: vi.fn(async () => ({ snapshot: snap, changes: [] })),
    status: vi.fn(async () => null),
    who: vi.fn(async () => []),
    health: vi.fn(async () => ({ status: "ok", version: "test" })),
    update: vi.fn(async () => null),
    checkUpdate: vi.fn(async () => null),
    applyUpdate: vi.fn(async () => null),
    openUpdatePage: vi.fn(async () => null),
    restartBackend: vi.fn(async () => null),
    events: vi.fn(() => () => {}),
    schools: vi.fn(async () => []),
    login: vi.fn(async () => ({ who: "Erika Beispiel, student" })),
  } as unknown as ApiClient;
}

export function testContext(snap: Snapshot, modules: ModuleDef[], settings: Record<string, unknown> = {}): Promise<AppContext> {
  return createApp(fakeApi(snap, settings), modules);
}

/** Waits for pending promises (data loads) to settle. */
export const settle = () => new Promise((r) => setTimeout(r, 0));
