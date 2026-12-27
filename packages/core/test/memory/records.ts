import { vi } from "vitest";
import type { MemoryItem } from "../../src/memory/contract.ts";
import type { Store } from "../../src/store.ts";

type Written = Pick<MemoryItem, "id" | "scope" | "text"> & Partial<Pick<MemoryItem, "topic" | "kind" | "state">>;
interface Source { excerpt?: string; entryId?: string | null; discussionId?: string }

/** Writes knowledge into the real storage under a name that a test can use, whatever an agent would have to say for that. */
export class Records {
  readonly #store: Store;
  readonly #discussionId: string;

  /** The discussion is the source of everything that names no other. */
  constructor(store: Store, discussionId: string) {
    this.#store = store;
    this.#discussionId = discussionId;
  }

  /** Adds an item, or a new revision of one. */
  put({ id, scope, text, state = "active", topic = "General", kind = "decision" }: Written, { excerpt = text, entryId = null, discussionId = this.#discussionId }: Source = {}) {
    const { memory } = this.#store;
    if (memory.sql.get(`SELECT 1 FROM memory_items WHERE id = ?`, id) === undefined) return memory.addSample({ id, scope, text, state, topic, kind, source: { excerpt, entryId, discussionId } });
    const cause = state === "active" ? "corrected" : state === "superseded" ? "superseded" : "withdrawn";
    memory.sql.run(`INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, position) SELECT id, revision + 1, ?, ?, source_id, ?, ? FROM memory_current WHERE id = ?`, state, text, cause, memory.sql.tick(), id);
  }

  /** The discussions of a project see it no longer, as if the project had stopped sharing it. */
  unshare(id: string, projectId: string) {
    this.#store.memory.sql.run(`DELETE FROM memory_item_projects WHERE item_id = ? AND project_id = ?`, id, projectId);
  }

  /** A change from elsewhere, between the look at the knowledge and the message that is made from it. */
  changeAfterNextRead(change: () => void) {
    const { memory } = this.#store;
    const read = memory.read.bind(memory);
    vi.spyOn(memory, "read").mockImplementationOnce((...input) => {
      const frame = read(...input);
      change();
      return frame;
    });
  }

  /** What the memory calls the decision that the person wrote down. */
  itemOf(decisionId: string) {
    return this.#store.memory.sql.get<{ id: string }>(`SELECT id FROM memory_items WHERE decision_id = ?`, decisionId)!.id;
  }
}
