import type { CompletionResults } from "@octave/contracts";
import type { Store } from "../store.ts";
import type { DiscussionRunners } from "../runners/discussions.ts";
import { TestingFolder } from "./testing-folders.ts";

export class Snapshots {
  readonly #store: Store;
  readonly #root: string | undefined;
  readonly #runners: DiscussionRunners | undefined;
  readonly #active = new Set<string>();
  #closed = false;

  constructor(store: Store, root: string | undefined, runners: DiscussionRunners | undefined) {
    this.#store = store;
    this.#root = root;
    this.#runners = runners;
  }

  close() {
    this.#closed = true;
  }

  async access(discussionId: string, save: boolean): Promise<CompletionResults["completion.snapshot"]> {
    const remote = this.#store.launches.implementation(discussionId);
    const unavailable = { status: "rejected", reason: "unavailable" } as const;
    if (!remote || !this.#root || this.#closed) return unavailable;
    const { runner, session } = remote;
    if (this.#active.has(session)) return { status: "rejected", reason: "busy" };
    this.#active.add(session);
    try {
      const folder = new TestingFolder(this.#root, session);
      if (!save) return { status: "snapshot", path: await folder.exists() ? folder.path : null };
      const allowed = () => {
        if (this.#closed) return false;
        const item = this.#store.implementations.findByDiscussion(discussionId);
        return item?.status === "started" && !item.completion && !this.#store.findDiscussion(discussionId)?.closedAt;
      };
      if (!allowed()) return unavailable;
      const runnerClient = await this.#runners?.resolve(runner);
      const files = await runnerClient?.snapshot?.(session);
      if (!files || !allowed()) return unavailable;
      if (typeof files === "string") return { status: "rejected", reason: files };
      const reason = await folder.update(files, allowed);
      return reason ? { status: "rejected", reason } : { status: "snapshot", path: folder.path };
    } catch {
      return unavailable;
    } finally {
      this.#active.delete(session);
    }
  }

  async clean(now: number, idle: () => boolean) {
    if (!this.#root) return;
    for (const { id, discussionId } of this.#store.implementations.all()) {
      if (this.#closed || !idle()) break;
      const remote = this.#store.launches.implementation(discussionId);
      if (!remote || this.#active.has(remote.session)) continue;
      const due = () => {
        if (this.#closed || !idle()) return false;
        const item = this.#store.implementations.find(id);
        const discussion = this.#store.findDiscussion(discussionId);
        if (!item || !discussion) return false;
        if (item.completion) return item.completion.status === "merged";
        return this.#store.cleanup.due("branches", now)(discussion.homeProjectId, discussion.closedAt);
      };
      if (!due()) continue;
      this.#active.add(remote.session);
      try {
        await new TestingFolder(this.#root, remote.session).update(null, due);
      } catch {
        // An unreadable or busy copy stays for another idle pass.
      } finally {
        this.#active.delete(remote.session);
      }
    }
  }
}
