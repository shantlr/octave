import { setTimeout as wait } from "node:timers/promises";
import type { StoredImplementation } from "../implementations/store.ts";
import type { DeliveryRequest, DeliverySnapshot, RunnerPlace } from "../runners/command.ts";
import { defaultRunnerFolder } from "../runners/ssh.ts";
import type { DiscussionRunners } from "../runners/discussions.ts";
import { git } from "../worktrees/git.ts";
import { WorktreeError, type WorktreeInspection } from "../worktrees/index.ts";
import { findIdentity, isAncestor, isIntegrated } from "./merge-git.ts";
import type { StoredCompletion } from "./store.ts";

export type Inspection = WorktreeInspection | {
  remote: RemoteSource;
  snapshot: DeliverySnapshot;
  state: "ready";
  writer: "none";
  issue?: never;
  binding: { branch: string; base: string; repository: { commonDir: string } };
  head: string;
};

const oid = /^[0-9a-f]{40}$/;
function unavailable() {
  return new WorktreeError("records-unreadable", "Octave could not verify the remote checkout. Check the connection and wait for work to finish, then refresh Review.");
}

/** Nothing is wrong with the checkout. The same request is worth another try later. */
export class RunnerUnreachable extends Error {}

/** Only Git objects cross to the destination. The source branch and index stay on the runner. */
export class RemoteSource {
  readonly #item: StoredImplementation;
  readonly #place: RunnerPlace;
  readonly #runners: DiscussionRunners | undefined;

  constructor(item: StoredImplementation, place: RunnerPlace, runners: DiscussionRunners | undefined) {
    this.#item = item;
    this.#place = place;
    this.#runners = runners;
  }

  async #ask(request: DeliveryRequest) {
    const client = await this.#runners?.resolve(this.#place);
    return await client?.delivery?.(this.#place.session, request);
  }

  async #request(request: DeliveryRequest) {
    try {
      return await this.#ask(request);
    } catch {
      throw unavailable();
    }
  }

  async commonDir() {
    return (await git(this.#item.repositoryPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).output.trim();
  }

  async inspect(): Promise<Inspection> {
    const commonDir = await this.commonDir();
    const response = await this.#request({ operation: "export" });
    if (!response || typeof response !== "object" || !response.pack) throw unavailable();
    const { pack, ...snapshot } = response;
    const { head, tree, base, index } = snapshot;
    const branch = this.#item.branch;
    if (branch !== "octave/" + this.#place.session || base !== this.#item.base || ![head, tree, base, index].every(id => oid.test(id))) throw unavailable();
    await git(commonDir, ["index-pack", "--stdin", "--strict"], { input: Buffer.from(pack, "base64").toString("latin1"), isRaw: true });
    if (!(await isAncestor(commonDir, base, head)) || (await git(commonDir, ["cat-file", "-t", tree])).output.trim() !== "tree") throw unavailable();
    return { remote: this, snapshot, state: "ready", writer: "none", binding: { branch, base, repository: { commonDir } }, head };
  }

  async commit({ head, tree, index }: DeliverySnapshot, message: string, canCommit: () => boolean) {
    const author = await findIdentity(await this.commonDir());
    if (!author || !canCommit()) return undefined;
    const result = await this.#request({ operation: "commit", head, tree, index, author, message });
    return typeof result === "string" && oid.test(result) ? result : undefined;
  }

  async unchanged({ head, tree, index }: DeliverySnapshot) {
    const now = await this.#request({ operation: "inspect" });
    return !!now && typeof now === "object" && now.head === head && now.tree === tree && now.index === index;
  }

  async sendTarget(head: string, target: string) {
    const { output } = await git(await this.commonDir(), ["pack-objects", "--stdout", "--revs"], { input: target + "\n^" + this.#item.base + "\n", isRaw: true });
    return await this.#request({ operation: "target", head, target, pack: Buffer.from(output, "latin1").toString("base64") }) === true;
  }

  /** Throws `RunnerUnreachable` when nobody can tell yet what became of it. Asking again never does harm. */
  async cleanup(stored: StoredCompletion) {
    if (stored.status !== "merged" || !(await isIntegrated(await this.commonDir(), stored))) throw unavailable();
    const remove = () => this.#ask({ operation: "remove", head: stored.source }).catch(() => {
      throw new RunnerUnreachable("Octave cannot reach this worktree on the runner now. It deletes the worktree when the runner is back.");
    });
    let result = await remove();
    if (result === "process-inspection-denied") {
      // Let a short-lived process exit outside the worker's write transaction.
      // Repeat the full safety checks, including the local integration check.
      await wait(1000);
      if (!(await isIntegrated(await this.commonDir(), stored))) throw unavailable();
      result = await remove();
      if (result === "process-inspection-denied") {
        throw new WorktreeError("records-unreadable", "Linux blocked Octave from checking open files on the runner. The worktree was kept. Close other sessions on the runner and retry cleanup.");
      }
    }
    if (result === "removal-running") throw new RunnerUnreachable("The runner is still deleting the worktree. Octave looks again soon.");
    if (result === "removal-failed") throw new WorktreeError("records-unreadable", `Some files of the worktree could not be deleted on the runner, for example because they belong to another account. Delete the folder removed-${this.#place.session} in ${this.#place.storage ?? defaultRunnerFolder} there, then retry cleanup.`);
    if (result !== true) {
      throw new WorktreeError("records-unreadable", "The remote checkout may have changed or still be in use. Octave left it in place.");
    }
  }
}
