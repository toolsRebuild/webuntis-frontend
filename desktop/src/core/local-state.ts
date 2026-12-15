import type { SettingsStore } from "./settings";

/** Years of homework and messages; it only keeps a list from growing forever. */
export const MAX_MARKS = 2000;

/**
 * GUI-only marks (homework done, message read) that WebUntis does not
 * know about. They are stored in the settings document under "state.*",
 * so they survive restarts. Exported settings leave them out.
 *
 * A mark stays when its item is not in the current data. That says little:
 * the section may have failed, sample data may be shown, or the item left
 * the overview window and comes back when that gets wider.
 */
export class IdSet {
  constructor(
    private readonly settings: SettingsStore,
    private readonly key: string,
  ) {}

  private ids(): string[] {
    return this.settings.get<string[]>(this.key, []);
  }

  has(id: string): boolean {
    return this.ids().includes(id);
  }

  /** Beyond MAX_MARKS the marks that were set first are dropped. */
  set(id: string, on: boolean): void {
    const rest = this.ids().filter((x) => x !== id);
    this.settings.set(this.key, on ? [...rest, id].slice(-MAX_MARKS) : rest);
  }

  toggle(id: string): void {
    this.set(id, !this.has(id));
  }
}
