import { beforeEach } from "vitest";
import { lifetime, temporaryFolder, type Lifetime, type Cleanup } from "../../../../tests/support/lifetime.ts";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import { freshFixture } from "../../../../packages/core/test/worktrees/copies.ts";
import type { CommandDraft, TerminalEvent, TerminalPlace, TerminalPlaceAnswer, TerminalSpace } from "@octave/contracts/terminal";
import { Terminals, type TerminalRecord } from "../../src/main/terminal/terminals.ts";

export let owner: Lifetime;
const undo: Cleanup[] = [];
let folder: Awaited<ReturnType<typeof temporaryFolder>> | undefined;
export function cleanup(step: Cleanup) {
  undo.push(step);
}
beforeEach(async () => {
  folder = await temporaryFolder();
  owner = await lifetime();
  cleanup(owner.close);
});
afterEach(async () => {
  const current = folder;
  folder = undefined;
  await current?.finish(undo.splice(0).reverse());
});

export const size = { cols: 100, rows: 30 };

export function createFolder() {
  return mkdtempSync(join(folder!.root, "terminal-"));
}

/** As the core does it: discussion `one` has an implementation in a real checkout, and `own` works in the folder of the person. */
export async function createWorld(...implementations: string[]) {
  const fixture = freshFixture(folder!.root);
  const worktrees = new Worktrees({ root: fixture.root });
  cleanup(() => worktrees.close());
  const keyOf = (discussionId: string) => ({ repositoryId: "repo-1", implementationId: discussionId });
  const bindings = await Promise.all(implementations.map((id) => worktrees.prepare({ ...fixture.request, implementationId: id })));

  const resolve = async ({ discussionId }: TerminalPlace): Promise<TerminalPlaceAnswer> => {
    const place = { title: `Discussion ${discussionId}`, repository: { name: "shop", path: fixture.repository } };
    if (discussionId === "unknown") return { status: "unavailable", code: "unknown", message: "There is no such discussion." };
    if (!implementations.includes(discussionId)) return { status: "ready", ...place, checkout: null };
    const { state, binding, issue } = await worktrees.inspect(keyOf(discussionId));
    if (state !== "ready") return { status: "unavailable", code: issue?.code ?? state, message: issue?.message ?? "Not ready.", ...place };
    const { path, branch, repository } = binding;
    return { status: "ready", ...place, checkout: { path, branch, commonDir: repository.commonDir } };
  };
  return { ...fixture, worktrees, bindings, keyOf, resolve };
}

export const placeOf = (discussionId: string, repositoryId = "repo-1"): TerminalPlace => ({ discussionId, repositoryId });

/** Without the settings of whoever runs this. */
const plainBash = { shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] }, env: { PS1: "$ " } as Record<string, string> };

export function createTerminals(resolve: (place: TerminalPlace) => Promise<TerminalPlaceAnswer>, folder = createFolder(), { shell, env } = plainBash) {
  const records: TerminalRecord[] = [];
  const left: string[] = [];
  const terminals = new Terminals({
    resolve,
    folder,
    record: (event) => records.push(event),
    onLeft: (names) => left.push(...names),
    shell,
    env: { ...process.env, ...env, OCTAVE_LAUNCH: "secret", GIT_DIR: "/wrong" },
  });
  cleanup(async () => {
    const remaining = await terminals.close();
    if (remaining.length) throw Error(`Terminal cleanup incomplete in ${folder}: ${remaining.join(", ")}`);
  });
  let state: TerminalSpace[] = [];
  terminals.follow("test", (event) => {
    if (event.type === "state") state = event.spaces;
  });

  /** A page that draws at once, unless `isSlow`. */
  const createView = (isSlow = false, owner: unknown = {}) => {
    const viewId = randomUUID();
    const events: TerminalEvent[] = [];
    let received = 0;
    const viewer = {
      owner,
      send: (event: TerminalEvent) => {
        events.push(event);
        if (event.type !== "output") return;
        received += event.data.length;
        if (!isSlow) setImmediate(() => terminals.reportDrawn(viewId, event.data.length));
      },
    };
    /** Since the last screen, which has all before it. */
    const text = () => events.slice(events.findLastIndex(({ type }) => type === "screen")).map((event) => ("data" in event ? event.data : "")).join("");
    return { viewId, events, viewer, received: () => received, text, type: (data: string) => terminals.input(viewId, data) };
  };

  const open = async (discussionId: string, { tabId = randomUUID() as string, isSlow = false, owner = {} as unknown, repositoryId = "repo-1" } = {}) => {
    const view = createView(isSlow, owner);
    const result = await terminals.startShell({ ...placeOf(discussionId, repositoryId), tabId, viewId: view.viewId, ...size }, view.viewer);
    return { ...view, tabId, result };
  };
  const show = (tabId: string) => {
    const view = createView();
    terminals.show(tabId, view.viewId, size, view.viewer);
    return { ...view, tabId };
  };
  const save = async (draft: Partial<CommandDraft>, discussionId = "own") => {
    const result = await terminals.saveCommand(placeOf(discussionId), null, { name: "Command", command: "true", port: null, env: [], ...draft });
    if (result.status === "rejected") throw new Error(result.message);
    return result.id;
  };
  const run = (discussionId: string, commandId: string, answer: Parameters<Terminals["run"]>[0]["answer"] = null) => terminals.run({ ...placeOf(discussionId), commandId, answer, ...size });
  const tabsOf = (discussionId: string, repositoryId = "repo-1") => state.find((space) => space.discussionId === discussionId && space.repositoryId === repositoryId)?.tabs ?? [];
  const tab = (tabId: string) => state.flatMap(({ tabs }) => tabs).find(({ id }) => id === tabId);
  return { terminals, folder, records, left, open, show, save, run, tabsOf, tab };
}

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
