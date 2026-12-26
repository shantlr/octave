import type { MemoryEdit, MemoryFrame, MemoryItem, MemoryPort, MemoryRef } from "../../src/memory/contract.ts";

type Manifest = NonNullable<ReturnType<MemoryPort["manifest"]>>;
type Source = NonNullable<ReturnType<MemoryPort["source"]>> & { /** Who may read the words. Without it, everyone who sees the item. */ discussionIds?: readonly string[] };

export interface FakeMemoryOptions {
  /** The projects of a discussion, its own one first. */
  projectsOf: (discussionId: string) => readonly string[];
  /** Takes everything that was staged as read. Without it, a test says when. */
  deliversAtOnce?: boolean;
  /** Returns what the real storage does: guidance, matches of the query, and all that the discussion was told or excluded. */
  searches?: boolean;
}

/** Keeps the promises of the port in plain maps. It has no search: every visible item is a candidate, which is the hardest case for the selection. */
export class FakeMemory implements MemoryPort {
  readonly #options: FakeMemoryOptions;
  readonly #revisions = new Map<string, MemoryItem[]>();
  readonly #sources = new Map<string, Source>();
  readonly #excluded = new Map<string, Set<string>>();
  readonly #staged = new Map<string, Manifest & { discussionId: string; sessionId: string; isDelivered: boolean }>();
  #version = 1;
  readonly queries: (string | undefined)[] = [];
  /** Runs before the next `stage`, as a change from elsewhere would. */
  beforeStage: (() => void) | undefined;

  constructor(options: FakeMemoryOptions) {
    this.#options = options;
  }

  /** Adds an item, or a new revision of one. */
  put(item: Partial<MemoryItem> & Pick<MemoryItem, "id" | "scope" | "text">, source?: Source): MemoryRef {
    const revisions = this.#revisions.get(item.id) ?? [];
    const revision = revisions.length + 1;
    revisions.push({ topic: "General", kind: "decision", state: "active", sourceId: `source-${item.id}`, ...revisions.at(-1), ...item, revision });
    this.#revisions.set(item.id, revisions);
    if (source) this.#sources.set(item.id, source);
    this.#version += 1;
    return { id: item.id, revision };
  }

  /** The item is gone for everyone, as after a project stops sharing it. */
  drop(id: string) {
    this.#revisions.delete(id);
    this.#version += 1;
  }

  deliver(runId: string) {
    this.#staged.get(runId)!.isDelivered = true;
  }

  read(discussionId: string, sessionId: string | null, query?: string): MemoryFrame {
    this.queries.push(query);
    const sent = [...this.#staged.values()].filter((run) => run.sessionId === sessionId && run.discussionId === discussionId && (run.isDelivered || this.#options.deliversAtOnce));
    return {
      version: String(this.#version),
      candidates: [...this.#revisions.values()].map((revisions) => revisions.at(-1)!).filter((item) => this.#sees(discussionId, item) && (!this.#options.searches || this.#finds(discussionId, item, query ?? ""))),
      excludedIds: [...(this.#excluded.get(discussionId) ?? [])],
      sent: [...new Map(sent.flatMap(({ injected }) => injected).map((ref) => [ref.id, ref])).values()],
    };
  }

  source(discussionId: string, { id }: MemoryRef) {
    const item = this.#revisions.get(id)?.at(-1);
    const source = this.#sources.get(id);
    if (!item || !source || !this.#sees(discussionId, item) || (source.discussionIds && !source.discussionIds.includes(discussionId))) return null;
    return { excerpt: source.excerpt, entryId: source.entryId };
  }

  edit(discussionId: string, expectedVersion: string, { id, revision }: MemoryRef, edit: MemoryEdit) {
    const revisions = this.#revisions.get(id);
    const item = revisions?.at(-1);
    if (!item || !this.#sees(discussionId, item)) return "denied";
    if (expectedVersion !== String(this.#version) || item.revision !== revision) return "stale";
    const excluded = this.#excluded.get(discussionId) ?? new Set();
    this.#excluded.set(discussionId, excluded);
    if (edit.action === "exclude") excluded.add(id);
    else if (edit.action === "include") excluded.delete(id);
    else if (item.scope.kind === "shared") return "denied";
    else if (edit.action === "correct") this.put({ ...item, text: edit.text });
    else if (edit.action === "withdraw") this.put({ ...item, state: "withdrawn" });
    else this.put(revisions!.at(-2) ?? { ...item, state: "withdrawn" });
    this.#version += 1;
    return "saved";
  }

  stage({ discussionId, sessionId, runId, expectedVersion, selected, injected, characters }: Parameters<MemoryPort["stage"]>[0]) {
    const change = this.beforeStage;
    this.beforeStage = undefined;
    change?.();
    if (expectedVersion !== String(this.#version)) return "stale";
    this.#staged.set(runId, { discussionId, sessionId, selected, injected, characters, isDelivered: false });
    return "staged";
  }

  manifest(discussionId: string, runId: string) {
    const run = this.#staged.get(runId);
    return run?.discussionId === discussionId ? { selected: run.selected, injected: run.injected, characters: run.characters } : null;
  }

  #finds(discussionId: string, { id, kind, topic, text }: MemoryItem, query: string) {
    const words = query.toLowerCase().split(" ");
    const isTold = [...this.#staged.values()].some((run) => run.discussionId === discussionId && [...run.selected, ...run.injected].some((ref) => ref.id === id));
    return kind === "decision" || kind === "preference" || isTold || this.#excluded.get(discussionId)?.has(id) || `${topic} ${text}`.toLowerCase().split(/\W+/).some((word) => word !== "" && words.includes(word));
  }

  #sees(discussionId: string, { scope }: MemoryItem) {
    const projects = this.#options.projectsOf(discussionId);
    if (scope.kind === "discussion") return scope.discussionId === discussionId;
    if (scope.kind === "project") return projects.includes(scope.projectId);
    return scope.kind === "personal" || scope.projectIds.some((id) => projects.includes(id));
  }
}
