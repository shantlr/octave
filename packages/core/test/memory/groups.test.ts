import type { ProjectKnowledge } from "@octave/contracts";
import { expect, test, vi } from "vitest";
import type { SampleKnowledge } from "../../src/memory/capture/store.ts";
import { git } from "../support/repository.ts";
import { commit, createShop, merge, start, until } from "./lifecycle-setup.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";

const calls = vi.hoisted(() => ({ names: [] as string[], all: 0 }));
vi.mock("../../src/memory/lifecycle/git-evidence.ts", async (load) => {
  const real = await load<typeof import("../../src/memory/lifecycle/git-evidence.ts")>();
  const counted = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value !== "function" ? value : (...input: unknown[]) => {
    calls.all += 1;
    calls.names.push(name);
    return (value as (...input: unknown[]) => unknown)(...input);
  }]));
  return counted as unknown as typeof real;
});

const shop = { kind: "project", projectId: "shop" } as const;
const said = (id: string, text: string, { discussionId = "plan", topic = "Price tags", ...more }: Partial<SampleKnowledge> & { discussionId?: string } = {}): SampleKnowledge => ({ id, scope: shop, topic, kind: "decision", state: "active", text, source: { discussionId, excerpt: `I said: ${text}`, entryId: null }, ...more });
type Octave = ReturnType<typeof start>;

const page = (octave: Octave, topic: string | null = "Price tags", query = "") => octave.handle({ type: "memory.project", projectId: "shop", topic, query });
const groups = ({ records }: ProjectKnowledge) => Object.fromEntries(records.map(({ id, group }) => [id, group]));
const preview = (octave: Octave, text: string, discussionId = "other") => {
  const result = octave.handle({ type: "memory.preview", discussionId, text, agent: sampleSelection });
  if (result.status !== "loaded") throw new Error(result.reason);
  return result.preview;
};
const sent = (octave: Octave, text: string, discussionId?: string) => preview(octave, text, discussionId).used.filter(({ item }) => !item.isEvidence).map(({ item }) => item.id).toSorted();

/** The approved brief of "plan", with work that has one commit. */
async function planned(octave: Octave, root: string, revisionId = "r1", goal = "Show whole prices", launchId?: string) {
  octave.approve(revisionId, goal);
  const repositoryId = octave.workspace().repositories[0]?.id ?? (await octave.add("shop", root));
  const work = await octave.launch(root, repositoryId, { type: "brief", revisionId }, launchId);
  commit(work.checkout, { [`${revisionId}.txt`]: "2\n" });
  work.run.finish();
  await octave.look();
  return { ...work, repositoryId };
}

test("the decisions of a discussion follow its merge, a revert and the merge after that, and are no other revision", async () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("rusty", "Tags rust", { kind: "problem" }), said("old", "Tags are round", { topic: "Tag shapes", discussionId: "other" })] });
  const root = createShop();
  const work = await planned(octave, root);
  expect(groups(page(octave))).toEqual({ whole: "work", rusty: "work" });
  merge(root, work.branch);
  await octave.look();
  expect(groups(page(octave))).toEqual({ whole: "past", rusty: "past" });
  expect(page(octave).topics).toEqual([{ name: "Price tags", count: 2, isCurrent: false }, { name: "Tag shapes", count: 1, isCurrent: true }]);
  // Built is built, so others still hear of it in full.
  expect(preview(octave, "Look at the price tags").context).toContain("Tags show whole prices");
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  await octave.look();
  expect(groups(page(octave))).toEqual({ whole: "work", rusty: "work" });
  git(root, "revert", "--no-edit", "HEAD");
  await octave.look();
  expect(page(octave).records.find(({ id }) => id === "whole")).toMatchObject({ group: "past", revision: 1, text: "Tags show whole prices", from: "About plan", hasSource: true });
  expect(octave.handle({ type: "memory.project-source", projectId: "shop", ref: { id: "whole", revision: 1 } })).toEqual({ status: "loaded", excerpt: "I said: Tags show whole prices" });
  expect(octave.handle({ type: "memory.project-source", projectId: "garden", ref: { id: "whole", revision: 1 } })).toEqual({ status: "rejected", reason: "hidden" });
});

test("an implementation has the decisions it was planned with, and others only when they name the topic", async () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("here", "Only here", { scope: { kind: "discussion", discussionId: "plan" }, topic: "Checks" })] });
  const work = await planned(octave, createShop());
  expect(work.run.run.prompt).toContain("Tags show whole prices");
  expect(work.run.run.prompt).toContain("Only here");
  expect(sent(octave, "Hello", work.discussionId)).toEqual(["here", "whole"]);
  expect(sent(octave, "Hello")).toEqual([]);
  expect(sent(octave, "Show the price of tags")).toEqual([]);
  expect(sent(octave, "Paint the price tags")).toEqual(["whole"]);
  expect(sent(octave, "Paint the price tags", "roses")).toEqual([]);
});

test("what was given up is not sent to others, and counts again with the work", async () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("rusty", "Tags rust", { kind: "problem" })] });
  const work = await planned(octave, createShop());
  octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped: true });
  expect(groups(page(octave))).toEqual({ whole: "dropped", rusty: "dropped" });
  expect(sent(octave, "Paint the price tags")).toEqual(["rusty"]);
  expect(preview(octave, "Paint the price tags").before).not.toContain("whole prices");
  expect(sent(octave, "Paint the price tags", "plan")).toEqual(["rusty", "whole"]);
  octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped: false });
  expect(groups(page(octave))).toEqual({ whole: "work", rusty: "work" });
  expect(sent(octave, "Paint the price tags")).toEqual(["rusty", "whole"]);
});

test("a second brief leaves the approval of the first one alone, and one merge is enough when the other is dropped", async () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices")] });
  const root = createShop();
  const first = await planned(octave, root, "r1", "Show whole prices", "launch-1");
  const approvals = () => octave.evidence().filter(({ text }) => text.startsWith("The person approved")).map(({ state }) => state).toSorted();
  // What comes after a launch is another brief. Until its own launch, a newer approval takes the place of the earlier one.
  octave.approve("early", "Show larger prices");
  octave.approve("r2", "Show much larger prices");
  expect(approvals()).toEqual(["active", "active", "superseded"]);
  octave.handle({ type: "discussion.rename", discussionId: "plan", title: "Another matter" });
  await octave.launch(root, first.repositoryId, { type: "brief", revisionId: "r2" }, "launch-2").then(({ id, run }) => {
    run.finish();
    return octave.handle({ type: "implementation.drop", implementationId: id, isDropped: true });
  });
  const second = await planned(octave, root, "r3", "Sound a bell", "launch-3");
  // Work that was dropped leaves its brief a draft, which this approval is about.
  expect(approvals()).toEqual(["active", "active", "superseded", "superseded"]);
  merge(root, first.branch);
  await octave.look();
  expect(groups(page(octave))).toEqual({ whole: "work" });
  octave.handle({ type: "implementation.drop", implementationId: second.id, isDropped: true });
  expect(groups(page(octave))).toEqual({ whole: "past" });
});

test("a record that the person moved stays there, whatever becomes of the work", async () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("big", "Tags are big"), said("rusty", "Tags rust", { kind: "problem" })] });
  const root = createShop();
  const work = await planned(octave, root);
  const move = (id: string, to: "rule" | "work" | "past" | null) => octave.handle({ type: "memory.project-edit", projectId: "shop", ref: { id, revision: 1 }, edit: { action: "move", to } });
  expect(move("whole", "work")).toEqual({ status: "accepted", undo: { ref: { id: "whole", revision: 1 }, edit: { action: "move", to: null } } });
  expect(move("big", "rule").status).toBe("accepted");
  expect(move("rusty", "rule")).toEqual({ status: "rejected", reason: "denied" });
  merge(root, work.branch);
  await octave.look();
  expect(groups(page(octave))).toEqual({ whole: "work", rusty: "past" });
  expect(page(octave, null).records).toMatchObject([{ id: "big", group: "rule", isMoved: true, isAutomatic: false }]);
  // The next session of any discussion of the project follows.
  expect(sent(octave, "Hello")).toEqual(["big"]);
  expect(sent(octave, "Hello", "roses")).toEqual([]);
  expect(move("big", null).status).toBe("accepted");
  expect(sent(octave, "Hello")).toEqual([]);
  expect(groups(page(octave))).toMatchObject({ big: "past" });
});

test("a merge sorts 40 decisions without asking Git for them, and a session that has them hears nothing again", async () => {
  const octave = start({ knowledge: Array.from({ length: 40 }, (_, index) => said(`d${index}`, `Tag number ${index} has its own color`)) });
  const root = createShop();
  const work = await planned(octave, root);
  const say = (text: string) => {
    octave.handle({ type: "message.submit", discussionId: "plan", submissionId: text, text, selection: sampleSelection, draft: { text, commentIds: [] } });
    const run = octave.agent.runs.at(-1)!;
    run.say("Fine.");
    run.finish();
    return run.run.prompt;
  };
  expect(say("Hello").match(/has its own color/g)).toHaveLength(40);
  await octave.look();
  const before = calls.all;
  merge(root, work.branch);
  await octave.look();
  const forMerge = calls.all - before;
  expect(forMerge).toBeLessThan(15);
  expect(Object.values(groups(page(octave)))).toEqual(Array.from({ length: 40 }, () => "past"));
  expect(calls.all - before).toBe(forMerge);
  expect(say("Go on")).not.toContain("has its own color");
});

test("nothing changed, so a look asks each repository once whether its history is whole", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  const works = [];
  for (let index = 0; index < 4; index++) {
    const work = await octave.launch(root, repositoryId, `Fix ${index}`, `launch-${index}`);
    commit(work.checkout, { [`${index}.txt`]: "1\n" });
    work.run.finish();
    works.push(work);
  }
  // Until nothing is new.
  await octave.look();
  await octave.look();
  calls.names.length = 0;
  await octave.look();
  // The end of a run can bring a look of its own. Each one asks for the branches and for this, whatever the number of works.
  const looks = calls.names.filter((name) => name === "readBranches").length;
  expect(looks).toBeLessThanOrEqual(2);
  expect(calls.names.toSorted()).toEqual([...Array.from({ length: looks }, () => "isShallow"), ...Array.from({ length: looks }, () => "readBranches")]);
  merge(root, works[2]!.branch);
  await octave.look();
  expect(octave.status("Fix 2").text).toContain("it is merged into main");
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  await octave.look();
  expect(octave.status("Fix 2").text).toContain("reverted later");
  await until(() => expect(octave.status("Fix 1").text).toContain("knows of no merge"));
});

test("the page of a project: what the person corrects, removes and adds, and each step back", () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("mine", "Keep it short", { scope: { kind: "personal" }, kind: "preference", discussionId: "roses" }), said("theirs", "Roses first", { scope: { kind: "project", projectId: "garden" }, discussionId: "roses" })] });
  expect(page(octave, null)).toMatchObject({ ruleCount: 1, topic: null, records: [{ id: "mine", isEverywhere: true, from: null, hasSource: false }], topics: [{ name: "Price tags", count: 1 }] });
  const edit = (id: string, revision: number, change: Parameters<typeof octave.handle<"memory.project-edit">>[0]["edit"]) => octave.handle({ type: "memory.project-edit", projectId: "shop", ref: { id, revision }, edit: change });
  expect(edit("theirs", 1, { action: "withdraw" })).toEqual({ status: "rejected", reason: "denied" });
  const corrected = edit("whole", 1, { action: "correct", text: "Tags show cents" });
  expect(page(octave).records).toMatchObject([{ text: "Tags show cents", revision: 2 }]);
  expect(edit("whole", 1, { action: "withdraw" })).toEqual({ status: "rejected", reason: "stale" });
  if (corrected.status !== "accepted" || !corrected.undo) throw new Error("No way back");
  octave.handle({ type: "memory.project-edit", projectId: "shop", ...corrected.undo });
  expect(page(octave).records).toMatchObject([{ text: "Tags show whole prices", revision: 3 }]);
  const removed = edit("whole", 3, { action: "withdraw" });
  expect(page(octave)).toMatchObject({ topic: null, topics: [] });
  if (removed.status !== "accepted" || !removed.undo) throw new Error("No way back");
  octave.handle({ type: "memory.project-edit", projectId: "shop", ...removed.undo });
  expect(page(octave).records).toHaveLength(1);

  const added = octave.handle({ type: "memory.add-rule", projectId: "shop", text: " Count everything twice " });
  expect(page(octave, null).records).toMatchObject([{ id: "mine" }, { text: "Count everything twice", from: null, isAutomatic: false }]);
  expect(preview(octave, "Hello").context).toContain("Count everything twice");
  expect(preview(octave, "Hello", "roses").context).not.toContain("Count everything twice");
  if (added.status !== "accepted" || !added.undo) throw new Error("No way back");
  octave.handle({ type: "memory.project-edit", projectId: "shop", ...added.undo });
  expect(page(octave, null).ruleCount).toBe(1);
  expect(octave.handle({ type: "memory.add-rule", projectId: "nowhere", text: "No" })).toEqual({ status: "rejected", reason: "denied" });
});

test("a search looks through all topics, and moves to the first one with a match", () => {
  const octave = start({ knowledge: [said("whole", "Tags show whole prices"), said("bell", "A bell rings at noon", { topic: "Sounds" }), said("rule", "Count twice", { isLasting: true, kind: "preference", topic: "Counting" })] });
  expect(page(octave, null, "bell")).toMatchObject({ ruleCount: 0, topic: "Sounds", topics: [{ name: "Sounds", count: 1 }], records: [{ id: "bell" }] });
  expect(page(octave, "Sounds", "twice")).toMatchObject({ ruleCount: 1, topic: null, topics: [], records: [{ id: "rule" }] });
  expect(page(octave, "Sounds", "nothing like it")).toMatchObject({ ruleCount: 0, topics: [], records: [] });
});

test("titles of a big topic go along once, and the person can ask for the rest in full", () => {
  const octave = start({ knowledge: Array.from({ length: 9 }, (_, index) => said(`d${index}`, `Tag number ${index}`)) });
  const say = (text: string) => {
    octave.handle({ type: "message.submit", discussionId: "other", submissionId: text, text, selection: sampleSelection, draft: { text, commentIds: [] } });
    const run = octave.agent.runs.at(-1)!;
    run.say("Fine.");
    run.finish();
    return run.run.prompt;
  };
  const text = "Put it on the price tags";
  expect(preview(octave, text).topics).toMatchObject([{ name: "Price tags", total: 9, isListed: false, more: [{ title: "About plan", items: Array.from({ length: 9 }, () => ({})) }] }]);
  expect(say(text)).toContain('{"title":"About plan","records":9,"session":"plan"}');
  expect(preview(octave, text)).toMatchObject({ context: "", topics: [{ isListed: true }] });
  const ids = ["d1", "d2"];
  expect(octave.handle({ type: "memory.request", discussionId: "other", ids, isWanted: true })).toEqual({ status: "accepted" });
  expect(preview(octave, text).requestedIds).toEqual(ids);
  expect(say("Now these")).toMatch(/Tag number 2[\s\S]*Tag number 1/);
  expect(preview(octave, text)).toMatchObject({ requestedIds: [], context: "" });
});
