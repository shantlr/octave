import type { DatabaseSync } from "node:sqlite";
import { defaultCleanupTiming, overrideCleanup, type CleanupKind, type CleanupOverride, type CleanupTiming, type CleanupWait } from "@octave/contracts";

const hour = 3_600_000;
const lengths: Record<CleanupWait, number> = { "24h": 24 * hour, "7d": 7 * 24 * hour, "30d": 30 * 24 * hour, never: Infinity };

interface Row {
  kind: CleanupKind;
  wait: CleanupWait;
}

/** The waiting times of a profile and of its projects. The connection belongs to the store of the core. */
export class CleanupStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  timing(): CleanupTiming {
    const rows = this.#database.prepare("SELECT kind, wait FROM cleanup_timing").all() as unknown as Row[];
    return { ...defaultCleanupTiming, ...Object.fromEntries(rows.map(({ kind, wait }) => [kind, wait])) };
  }

  save(kind: CleanupKind, wait: CleanupWait) {
    this.#database.prepare("INSERT INTO cleanup_timing (kind, wait) VALUES (?, ?) ON CONFLICT (kind) DO UPDATE SET wait = excluded.wait").run(kind, wait);
  }

  /** On until the person says otherwise. */
  includesDropped() {
    return this.#database.prepare("SELECT is_included AS isIncluded FROM cleanup_dropped").get()?.["isIncluded"] !== 0;
  }

  includeDropped(isIncluded: boolean) {
    this.#database.prepare("INSERT INTO cleanup_dropped (id, is_included) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET is_included = excluded.is_included").run(Number(isIncluded));
  }

  /** By project, and only those with a choice of their own. */
  overrides() {
    const overrides = new Map<string, CleanupOverride>();
    for (const { projectId, kind, wait } of this.#database.prepare("SELECT project_id AS projectId, kind, wait FROM project_cleanup_timing").all() as unknown as (Row & { projectId: string })[]) {
      overrides.set(projectId, overrideCleanup(overrides.get(projectId), kind, wait)!);
    }
    return overrides;
  }

  saveOverride(projectId: string, override: CleanupOverride) {
    this.#database.prepare("DELETE FROM project_cleanup_timing WHERE project_id = ?").run(projectId);
    for (const [kind, wait] of Object.entries(override)) this.#database.prepare("INSERT INTO project_cleanup_timing (project_id, kind, wait) VALUES (?, ?, ?)").run(projectId, kind, wait);
  }

  /** Whether something of this project has waited long enough. Reads the choices once, for a whole list. */
  due(kind: CleanupKind, now: number) {
    const timing = this.timing();
    const overrides = this.overrides();
    return (projectId: string, since: string | null) => since !== null && Date.parse(since) <= now - lengths[overrides.get(projectId)?.[kind] ?? timing[kind]];
  }
}
