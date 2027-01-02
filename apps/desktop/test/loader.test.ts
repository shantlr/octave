import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBrief, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent } from "../../../packages/core/src/agent.ts";
import { Core } from "../../../packages/core/src/core.ts";
import { runIdFor } from "../../../packages/core/src/ids.ts";
import { sampleSelection } from "../../../packages/core/src/sample-catalog.ts";
import { scenarios } from "../../../packages/core/src/scenarios.ts";
import { databasePath } from "../../../packages/core/test/support/database.ts";
import { createLoader } from "../src/renderer/loader.ts";
import { hasContent, hasIdeas, ideasKey, initialState, reduce, type Action, type WorkspaceState } from "../src/renderer/workspace-state.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-loader-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true });
});

const ids = ["a", "b", "c", "d"];

/** A window beside a real core. Answers and events each keep their order, and one can overtake the other, as between processes. */
function open({ saved }: { saved?: string } = {}) {
  let state: WorkspaceState = initialState;
  const events: WorkspaceEvent[] = [];
  const answers: (() => void)[] = [];
  const asked: CoreCommand[] = [];
  /** On their way to the window. There is no editor for these yet. */
  const coming = new Set<string>();
  let isDown = false;
  let receive = (_: WorkspaceEvent) => {};
  const agent = new ScriptedAgent({ script: scenarios.empty.script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios.empty, agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  handle({ type: "project.create", projectId: "p", discussionId: "a", name: "Shop", color: "#6d5bd0", agentOverride: null });
  for (const id of ids.slice(1)) handle({ type: "discussion.create", discussionId: id, projectId: "p" });
  const say = (discussionId: string, submissionId: string) => handle({ type: "message.submit", discussionId, submissionId, text: `Hello ${submissionId}`, selection: sampleSelection });
  const reply = (submissionId: string, steps = 4) => {
    for (let step = 0; step < steps; step += 1) agent.deliver(runIdFor(submissionId));
  };
  for (const id of ids) {
    say(id, `first-${id}`);
    reply(`first-${id}`);
    handle({ type: "idea.save", ideaId: `idea-${id}`, projectId: "p", text: `Idea ${id}`, source: { discussionId: id, entryId: null, quote: "", start: null } });
  }
  events.length = 0;

  const openedBy = (command: CoreCommand) => (command.type === "discussion.get" ? [command.discussionId] : command.type === "workspace.get" ? (command.view?.opened ?? []) : []);
  const ask = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) =>
    new Promise<ReturnType<typeof handle<Type>>>((resolve, reject) => {
      asked.push(command);
      // The core answers at once. Only the way back takes time.
      const answer = isDown ? undefined : structuredClone(handle(command));
      const wanted = openedBy(command);
      for (const id of wanted) coming.add(id);
      answers.push(() => {
        for (const id of wanted) coming.delete(id);
        return answer === undefined ? reject(new Error("The core did not answer")) : resolve(answer);
      });
    });
  const dispatch = (action: Action) => {
    state = reduce(state, action);
  };
  const loader = createLoader({
    bridge: {
      getWorkspace: (view) => ask({ type: "workspace.get", ...(view && { view }) }),
      getDiscussion: (discussionId) => ask({ type: "discussion.get", discussionId }),
      ideas: { get: (projectId) => ask({ type: "ideas.get", projectId }) },
      onWorkspaceEvent: (listener) => {
        receive = listener;
        return () => {};
      },
    },
    get: () => state,
    dispatch,
    savedSelection: () => (saved ? { mainId: saved, threadId: saved } : undefined),
  });
  const window = {
    core, handle, say, reply, asked, events, loader, dispatch,
    state: () => state,
    setDown: (value: boolean) => { isDown = value; },
    hear: (count = events.length) => {
      for (const event of events.splice(0, count)) receive(event);
    },
    answer: async () => {
      answers.shift()?.();
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    },
    settle: async () => {
      while (answers.length || events.length) {
        window.hear();
        await window.answer();
      }
    },
    /** As the window does for whatever it shows. */
    show: (id: string) => {
      dispatch({ type: "selected", discussionId: id });
      loader.discussion(id);
    },
    texts: (id: string) => {
      const transcript = state.transcripts.get(id);
      return transcript?.ids.map((entryId) => transcript.byId.get(entryId)!.text) ?? [];
    },
    /** An editor puts its text on screen itself, and there is one only for a discussion that is loaded. */
    write: (id: string, goal: string) => {
      const brief = { ...emptyBrief, goal };
      if (hasContent(state.workspace, id)) dispatch({ type: "brief", discussionId: id, brief });
      else if (coming.has(id)) return;
      handle({ type: "brief.save", discussionId: id, brief });
    },
    /** What the core has now. */
    saved: (id: string) => {
      const whole = handle({ type: "workspace.get" });
      return { texts: whole.entries.filter(({ discussionId }) => discussionId === id).map(({ text }) => text), runs: whole.runs.filter(({ discussionId }) => discussionId === id), briefs: whole.briefs[id], ideas: whole.ideas };
    },
  };
  return window;
}

const loads = (asked: CoreCommand[]) => asked.flatMap((command) => (command.type === "discussion.get" ? [command.discussionId] : command.type === "ideas.get" ? [`ideas of ${command.projectId}`] : []));

test("the window starts with the saved session and asks for another one only when it is opened", async () => {
  const window = open({ saved: "c" });
  window.loader.start();
  await window.settle();
  expect(window.asked).toMatchObject([{ type: "workspace.get", view: { opened: ["c"], ideas: [], drafts: [] } }]);
  expect(ids.map((id) => hasContent(window.state().workspace, id))).toEqual([false, false, true, false]);
  expect(window.texts("a")).toEqual([]);

  for (const id of ["c", "a", "c", "a"]) {
    window.show(id);
    await window.settle();
  }
  expect(loads(window.asked)).toEqual(["a"]);
  expect(window.texts("a")).toEqual(window.saved("a").texts);
});

test("a discussion stays current after it was loaded, and one that was never opened only says that something is new", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.say("a", "second-a");
  window.say("b", "second-b");
  window.hear();
  expect(window.texts("a")).toContain("Hello second-a");
  expect(window.texts("b")).toEqual([]);
  window.hear();
  expect(window.state().runs.findLast(({ discussionId }) => discussionId === "b")).toMatchObject({ submissionId: "second-b", status: "streaming" });
  window.reply("second-b");
  window.hear();
  expect(window.state().runs.findLast(({ discussionId }) => discussionId === "b")).toMatchObject({ status: "completed" });
  expect([...window.state().unread]).toEqual(["b"]);

  window.show("b");
  await window.settle();
  expect(window.texts("b")).toEqual(window.saved("b").texts);
  expect([...window.state().unread]).toEqual([]);
});

test("a reply that grows while its discussion loads is there once, whichever arrives first", async () => {
  for (const order of ["events first", "answer first", "between"] as const) {
    const window = open({ saved: "a" });
    window.loader.start();
    await window.settle();
    window.say("b", "live");
    window.reply("live", 1);
    window.show("b");
    window.reply("live", 1);
    if (order === "events first") window.hear();
    if (order === "between") window.hear(2);
    await window.answer();
    window.reply("live", 2);
    await window.settle();
    expect(window.texts("b"), order).toEqual(window.saved("b").texts);
    expect(window.state().runs.filter(({ discussionId }) => discussionId === "b"), order).toEqual(window.saved("b").runs);
    window.core.close();
    rmSync(folder, { recursive: true });
    folder = mkdtempSync(join(tmpdir(), "octave-loader-"));
  }
});

test("switching quickly loads each discussion once, and late answers change nothing on screen", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  for (const id of ["b", "c", "d", "b", "c", "a"]) window.show(id);
  expect(loads(window.asked)).toEqual(["b", "c", "d"]);
  await window.settle();
  expect(window.state().selectedId).toBe("a");
  for (const id of ids) expect(window.texts(id)).toEqual(window.saved(id).texts);
  expect([...window.state().unread]).toEqual([]);
});

test("a failed load says so, and trying again brings everything", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.setDown(true);
  window.show("b");
  await window.settle();
  expect([...window.state().failedLoads]).toEqual(["b"]);
  // Showing it again does not ask by itself.
  window.show("b");
  expect(loads(window.asked)).toEqual(["b"]);
  window.setDown(false);
  window.say("b", "meanwhile");
  window.hear();
  window.dispatch({ type: "load-retried", key: "b" });
  window.loader.discussion("b");
  await window.settle();
  expect(window.state().failedLoads.size).toBe(0);
  expect(window.texts("b")).toEqual(window.saved("b").texts);
});

test("after a missed event, only what is on screen comes again, and replies that were missed are unread", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.show("b");
  await window.settle();
  window.show("a");
  window.say("b", "second-b");
  window.say("c", "second-c");
  window.reply("second-c");
  window.say("a", "second-a");
  // All of it gets lost on the way, and the next event shows that.
  window.events.length = 0;
  window.reply("second-b");
  await window.settle();
  expect(window.asked.at(-1)).toMatchObject({ type: "workspace.get", view: { opened: ["a"] } });
  expect(ids.map((id) => hasContent(window.state().workspace, id))).toEqual([true, false, false, false]);
  expect(window.texts("a")).toEqual(window.saved("a").texts);
  expect([...window.state().unread].sort()).toEqual(["b", "c"]);
  window.show("b");
  await window.settle();
  expect(window.texts("b")).toEqual(window.saved("b").texts);
  expect([...window.state().unread]).toEqual(["c"]);
});

test("a discussion that loads during a repair is asked for again", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.show("b");
  window.say("c", "lost");
  window.events.splice(0, 1);
  window.hear();
  // The answer from before the repair comes too late to count.
  await window.answer();
  expect(hasContent(window.state().workspace, "b")).toBe(false);
  window.loader.discussion("b");
  await window.settle();
  expect(hasContent(window.state().workspace, "b")).toBe(true);
  expect(window.texts("b")).toEqual(window.saved("b").texts);
});

test("an answer that waits for an event that never comes ends in a repair", async () => {
  vi.useFakeTimers();
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.say("b", "lost");
  window.events.length = 0;
  window.show("b");
  await window.answer();
  expect(hasContent(window.state().workspace, "b")).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  await window.settle();
  expect(window.asked.at(-1)).toMatchObject({ type: "workspace.get", view: { opened: ["b"] } });
  expect(window.texts("b")).toEqual(window.saved("b").texts);
});

test("two answers that overtake their events need no repair once those arrive", async () => {
  vi.useFakeTimers();
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.say("a", "next-a");
  window.show("b");
  window.show("c");
  await window.answer();
  await window.answer();
  window.hear();
  await vi.advanceTimersByTimeAsync(5000);
  expect([hasContent(window.state().workspace, "b"), hasContent(window.state().workspace, "c")]).toEqual([true, true]);
  expect(window.asked.filter(({ type }) => type === "workspace.get")).toHaveLength(1);
});

test("the Ideas of a project come when they are opened, with what changed meanwhile", async () => {
  const window = open({ saved: "a" });
  for (const discussionId of ["early", "late"]) window.handle({ type: "idea.start", discussionId, projectId: "p", ideaIds: ["idea-a"] });
  window.events.length = 0;
  window.loader.start();
  await window.settle();
  window.show("late");
  await window.settle();
  window.asked.length = 0;
  expect(window.state().workspace!.ideas.notes.map(({ id }) => id)).toEqual(["idea-a"]);
  // Saved with Ideas closed. The note beside the composer says so.
  window.handle({ type: "idea.capture", ideaId: "quick", projectId: "p", text: "Quick" });
  window.hear();
  expect(window.state().workspace!.ideas.notes.map(({ id }) => id)).toEqual(["idea-a", "quick"]);

  window.loader.ideas("p");
  window.handle({ type: "idea.save", ideaId: "idea-b", projectId: "p", text: "Changed", source: null });
  window.handle({ type: "idea.remove", ideaId: "idea-c", canUndo: true });
  window.hear();
  await window.settle();
  expect(loads(window.asked)).toEqual(["ideas of p"]);
  expect(hasIdeas(window.state().workspace, "p")).toBe(true);
  expect(window.state().workspace!.ideas.notes.filter(({ isRemoved }) => !isRemoved)).toEqual(window.saved("a").ideas.notes);
  expect(window.state().workspace!.ideas.links).toEqual(window.saved("a").ideas.links);

  window.setDown(true);
  window.loader.ideas("other");
  await window.settle();
  expect([...window.state().failedLoads]).toEqual([ideasKey("other")]);
});

test("a repair keeps the Ideas that are on screen, and only those", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  const leave = window.loader.showIdeas("p");
  window.loader.ideas("p");
  await window.settle();
  const repair = async (id: string) => {
    window.say(id, `next-${id}`);
    window.events.shift();
    window.hear();
    // The old ones stay until the new ones are here.
    expect(hasIdeas(window.state().workspace, "p")).toBe(true);
    await window.settle();
    return window.asked.at(-1);
  };
  expect(await repair("b")).toMatchObject({ type: "workspace.get", view: { ideas: ["p"] } });
  expect(hasIdeas(window.state().workspace, "p")).toBe(true);
  expect(window.state().workspace!.ideas.notes).toHaveLength(ids.length);
  leave();
  expect(await repair("c")).toMatchObject({ type: "workspace.get", view: { ideas: [] } });
  expect(hasIdeas(window.state().workspace, "p")).toBe(false);
});

test("a brief that changes elsewhere is counted without its text, and there in full once it is opened", async () => {
  const window = open({ saved: "a" });
  window.loader.start();
  await window.settle();
  window.write("b", "Show the price.");
  window.hear();
  expect(window.state().workspace!.briefs).toEqual({});
  expect(window.state().workspace!.outlines!["b"]).toMatchObject({ outcomes: [{ id: "brief-1" }] });
  window.show("b");
  await window.settle();
  expect(window.state().workspace!.briefs["b"]).toEqual(window.saved("b").briefs);
});

/** Repeatable, and different enough to find orders that nobody thought of. */
function numbers(seed: number) {
  let value = seed;
  return (below: number) => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return Math.floor((value / 2147483648) * below);
  };
}

test("whatever order things happen in, an opened discussion ends up as it is saved", async () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const next = numbers(seed);
    const window = open({ saved: "a" });
    window.loader.start();
    const live = new Map<string, string>();
    let count = 0;
    for (let step = 0; step < 60; step += 1) {
      const id = ids[next(ids.length)]!;
      const choice = next(8);
      if (choice === 0 && !live.has(id)) {
        live.set(id, `message-${++count}`);
        window.say(id, live.get(id)!);
      } else if (choice === 1 && live.has(id)) {
        window.reply(live.get(id)!);
        live.delete(id);
      } else if (choice === 2 && window.state().workspace) window.show(id);
      else if (choice === 3) await window.answer();
      else if (choice === 4) window.write(id, `Goal ${step}`);
      else if (choice === 5 && next(4) === 0) window.events.splice(0, 1);
      else window.hear(next(4));
    }
    // Whatever got lost shows with the next event.
    window.handle({ type: "project.update", projectId: "p", name: "Shop", color: "#6d5bd0", agentOverride: null });
    await window.settle();
    for (const id of ids) {
      window.show(id);
      await window.settle();
      expect(window.texts(id), `seed ${seed}`).toEqual(window.saved(id).texts);
      expect(window.state().runs.filter(({ discussionId }) => discussionId === id), `seed ${seed}`).toEqual(window.saved(id).runs);
      expect(window.state().workspace!.briefs[id], `seed ${seed}`).toEqual(window.saved(id).briefs);
    }
    window.core.close();
    rmSync(folder, { recursive: true });
    folder = mkdtempSync(join(tmpdir(), "octave-loader-"));
  }
});
