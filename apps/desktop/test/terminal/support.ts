import { afterEach } from "vitest";
import { Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import { createFixture } from "../../../../packages/core/test/worktrees/fixture.ts";
import type { TerminalEvent } from "@octave/contracts/terminal";
import { Terminals, type TerminalRecord } from "../../src/main/terminal/terminals.ts";
import type { ImplementationWorkspace } from "../../src/main/terminal/workspace.ts";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

export const size = { cols: 100, rows: 30 };

/** As a host does it: discussion `one` has implementation `one`, in a real checkout that M4-A made. */
export async function createWorld(...discussions: string[]) {
  const fixture = createFixture();
  const worktrees = new Worktrees({ root: fixture.root });
  undo.push(fixture.remove, () => worktrees.close());
  const keyOf = (discussionId: string) => ({ repositoryId: "repo-1", implementationId: discussionId });
  const bindings = await Promise.all(discussions.map((id) => worktrees.prepare({ ...fixture.request, implementationId: id })));

  const resolve = async (discussionId: string): Promise<ImplementationWorkspace> => {
    if (!discussions.includes(discussionId)) return { status: "unavailable", code: "no-implementation", message: "This discussion has no implementation." };
    const { state, binding, issue } = await worktrees.inspect(keyOf(discussionId));
    return state === "ready" ? { status: "ready", binding } : { status: "unavailable", code: issue?.code ?? state, message: issue?.message ?? "Not ready.", implementationId: discussionId };
  };
  return { ...fixture, worktrees, bindings, keyOf, resolve };
}

export function createTerminals(resolve: (discussionId: string) => Promise<ImplementationWorkspace>) {
  const records: TerminalRecord[] = [];
  // Without the settings of whoever runs this.
  const terminals = new Terminals({ resolve, record: (event) => records.push(event), shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] }, env: { ...process.env, PS1: "$ ", OCTAVE_LAUNCH: "secret", GIT_DIR: "/wrong" } });
  undo.push(() => terminals.close());
  let count = 0;

  /** A page that draws at once, unless `isSlow`. */
  const show = async (discussionId: string, { restart = false, isSlow = false, owner = {} as unknown, ...at } = {}) => {
    const viewId = `view-${(count += 1)}`;
    const events: TerminalEvent[] = [];
    let received = 0;
    const result = await terminals.open({ discussionId, viewId, restart, ...size, ...at }, {
      owner,
      send: (event) => {
        events.push(event);
        if (event.type !== "output") return;
        received += event.data.length;
        if (!isSlow) setImmediate(() => terminals.reportDrawn(viewId, event.data.length));
      },
    });
    return {
      viewId,
      result,
      events,
      received: () => received,
      text: () => events.map((event) => ("data" in event ? event.data : "")).join(""),
      type: (data: string) => terminals.input(viewId, data),
      exit: () => events.find((event) => event.type === "ended")?.exit,
    };
  };
  return { terminals, records, show };
}

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
