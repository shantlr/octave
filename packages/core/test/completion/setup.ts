import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import type { RepositoryDelivery } from "@octave/contracts";
import type { CompletionStep } from "../../src/completion/completions.ts";
import { createRepository, git } from "../support/repository.ts";
import { addRepository, commitAndHead, eventually, head, launch, newFolder, openCore, projectId, remove, type Octave } from "./fixture.ts";
import { repositoryCopies } from "../support/repository-copies.ts";

const copyRepository = repositoryCopies((root) => {
  createRepository(root, { "price.txt": "10\n", "src/keep.txt": "keep\n", ".gitignore": ".env\nnode_modules/\n" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
});

// Shared by the test files beside it. Each file is a process of its own, so they run at the same time.

export let folder: string;
export let opened: Octave[];

beforeEach(() => {
  folder = newFolder();
  opened = [];
});

afterEach(async () => {
  for (const octave of opened) await close(octave);
  remove(folder);
});

export async function close({ core }: Octave) {
  try {
    core.close();
  } catch {
    // The test closed it.
  }
  await core.settle(5000);
}

export function open(afterStep?: (step: CompletionStep) => void | Promise<void>) {
  const octave = openCore(folder, afterStep);
  opened.push(octave);
  return octave;
}

export const direct: RepositoryDelivery = { mode: "local", targetRef: "refs/heads/main", removesCheckout: false, method: "merge" };

/** A repository with a name for merge commits, and one implementation with one commit. */
export async function prepared({ delivery = direct, afterStep, change = { "price.txt": "11\n" } }: { delivery?: RepositoryDelivery | null; afterStep?: (step: CompletionStep) => void | Promise<void>; change?: Record<string, string> | null } = {}) {
  const root = copyRepository(join(folder, "app"));
  const octave = open(afterStep);
  const [repositoryId] = await addRepository(octave, root);
  if (delivery) expect(await octave.complete({ type: "delivery.save", repositoryId: repositoryId!, delivery })).toEqual({ status: "accepted" });
  const work = await launch(octave, repositoryId!);
  const source = change ? commitAndHead(work.checkout, change) : head(work.checkout);
  return { octave, root, repositoryId: repositoryId!, source, start: head(root), ...work };
}
export let operations = 0;

export async function merge(octave: Octave, discussionId: string, more: { token?: string; operationId?: string; removesCheckout?: boolean; message?: string } = {}) {
  const token = more.token ?? (await octave.preview(discussionId)).token ?? "none";
  return octave.complete({ type: "completion.merge", discussionId, operationId: `operation-${++operations}`, removesCheckout: false, ...more, token });
}

export const blockOf = async (octave: Octave, discussionId: string) => (await octave.preview(discussionId)).blocked?.code;
export const cleaned = (octave: Octave, discussionId: string) => eventually(() => { const { state, issue } = octave.found(discussionId).completion!.cleanup; return state !== "pending" || issue !== null; }, "the cleanup");

/** What agents in another discussion hear about the work. */
export const known = (octave: Octave, discussionId: string) => {
  const other = octave.workspace().discussions.find(({ id, homeProjectId }) => id !== discussionId && homeProjectId === projectId)!;
  return octave.core.knowledge.read(other.id, null).candidates.find(({ isEvidence, text }) => isEvidence && text.startsWith("Implementation"))!.text;
};

export const parentsOf = (root: string, ref: string) => git(root, "rev-list", "--parents", "-1", ref).trim().split(" ").slice(1);
