import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { briefOf, documentText, emptyBrief, type Brief } from "@octave/contracts";
import { expect, test } from "vitest";
import { commit, createShop, folder, merge, openCopy, start, stop } from "./memory/lifecycle-setup.ts";

const edit = (work: (database: DatabaseSync) => void) => {
  const database = new DatabaseSync(join(folder, "octave.db"));
  work(database);
  database.close();
};
const stored = () => {
  const copy = openCopy();
  const { content } = copy.prepare("SELECT content FROM briefs WHERE discussion_id = 'plan'").get() as { content: string };
  copy.close();
  return JSON.parse(content) as Brief;
};
/** The profile as it was before every brief was part of a plan. */
const makeOld = (brief: Brief) => edit((database) => {
  database.exec("DROP TRIGGER IF EXISTS brief_revisions_stay");
  database.prepare("UPDATE briefs SET content = ?").run(JSON.stringify(brief));
  database.exec(`UPDATE brief_revisions SET artifacts = '[]'; UPDATE brief_updates SET outcome_id = NULL;`);
});
/** What a window gets that has the discussion open. */
const open = (octave: ReturnType<typeof start>) => octave.handle({ type: "workspace.get", view: { ...nothing, opened: ["plan"] } });
const nothing = { opened: [], withMessages: [], ideas: [], drafts: [] };

/** One brief was launched and merged, one was dropped and one is approved. The person has written more since. */
async function createOld(goal: string) {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  octave.approve("first", "Whole prices");
  const first = await octave.launch(root, repositoryId, { type: "brief", revisionId: "first" }, "launch-1");
  commit(first.checkout, { "price.txt": "2\n" });
  first.run.finish();
  octave.approve("second", "Sound a bell");
  const second = await octave.launch(root, repositoryId, { type: "brief", revisionId: "second" }, "launch-2");
  second.run.finish();
  octave.handle({ type: "implementation.drop", implementationId: second.id, isDropped: true });
  octave.approve("third", "Sound two bells");
  await stop(octave.core);
  makeOld({ ...emptyBrief, goal, openQuestions: "How loud?", excludedDecisionIds: ["x"], agentVersion: 4 });
  return { root, first, second };
}

test("an old discussion becomes a plan once somebody opens it, with everything that it had", async () => {
  const { root, first } = await createOld("Sound three bells");
  const octave = start();
  // The sidebar counts it without opening or changing it.
  const outline = octave.handle({ type: "workspace.get", view: nothing }).outlines!["plan"];
  expect(outline).toEqual({ outcomes: [{ id: "ready-1", title: "About plan", requires: [], revisionIds: ["first"] }, { id: "brief-1", title: "About plan", requires: [], revisionIds: ["second", "third"] }] });
  expect(stored().plan).toBeUndefined();

  const { briefs, briefWork, implementations } = open(octave);
  const { plan } = briefs["plan"]!;
  expect(plan).toMatchObject({ branch: "main", current: "brief-1", outcomes: [{ id: "ready-1", document: "Whole prices" }, { id: "brief-1", document: "Sound three bells\n\n## Open questions\n- How loud?" }] });
  expect(briefs["plan"]).toMatchObject({ goal: "", excludedDecisionIds: ["x"] });
  expect(briefWork.revisions.map(({ id, number }) => [id, number])).toEqual([["first", 1], ["second", 2], ["third", 3]]);
  expect(briefWork.updates.at(-1)).toMatchObject({ briefId: "brief-1" });
  expect(octave.handle({ type: "workspace.get", view: nothing }).outlines!["plan"]).toEqual(outline);

  // The links of the sessions stay, and a launched brief cannot change. The draft is as open as before.
  expect(implementations.map(({ discussionId, scope }) => [discussionId, scope.type === "brief" && scope.revisionId])).toContainEqual([first.discussionId, "first"]);
  const write = (id: string, document: string) => octave.handle({ type: "brief.save", discussionId: "plan", brief: { ...stored(), plan: { ...plan!, outcomes: plan!.outcomes.map((node) => (node.id === id ? { ...node, document } : node)) } } }).status;
  expect(write("ready-1", "Something else")).toBe("rejected");
  expect(write("brief-1", "Sound four bells")).toBe("accepted");
  merge(root, first.branch);
  await octave.look();
  await stop(octave.core);
  expect(start().workspace().briefs["plan"]!.plan!.outcomes.map(({ id }) => id)).toEqual(["ready-1", "brief-1"]);
});

test("words that only repeat what was launched are no draft, and the approval of a draft still counts", async () => {
  await createOld("Sound two bells");
  edit((database) => database.exec(`UPDATE briefs SET content = json_remove(json_set(content, '$.openQuestions', ''), '$.excludedDecisionIds')`));
  const octave = start();
  const repositoryId = octave.workspace().repositories[0]!.id;
  // Nothing changed since Ready 3, so it can start right away.
  await octave.launch(octave.workspace().repositories[0]!.path, repositoryId, { type: "brief", revisionId: "third" }, "launch-3").then(({ run }) => run.finish());
  await stop(octave.core);
  makeOld({ ...emptyBrief, goal: "Sound two bells", parked: "Later" });
  const again = start();
  const brief = open(again).briefs["plan"]!;
  expect(brief.plan!.outcomes.map(({ id }) => id)).toEqual(["ready-1", "ready-3"]);
  expect(brief.plan!.outcomes[1]!.document).toContain("- Later");
  expect(brief.plan!.current).toBeUndefined();
  // New work gets an ID of its own.
  expect(again.handle({ type: "brief.save", discussionId: "plan", brief: { ...briefOf(brief, undefined), goal: "Paint the tags" } })).toEqual({ status: "accepted" });
  expect(again.workspace().briefs["plan"]!.plan!.outcomes.map(({ id, document }) => [id, document])).toEqual([["ready-1", "Whole prices"], ["ready-3", "Sound two bells\n\n## Parked for later\n- Later"], ["brief-1", "Paint the tags"]]);
});

test("a conversion that fails keeps the original, and trying again makes one plan", async () => {
  await createOld("Sound three bells");
  const original = stored();
  edit((database) => database.exec(`CREATE TRIGGER full BEFORE UPDATE ON brief_updates BEGIN SELECT RAISE(ABORT, 'disk full'); END`));
  const broken = start();
  const shown = open(broken).briefs["plan"]!;
  expect(documentText(shown)).toBe(documentText(original));
  expect(shown.plan).toBeUndefined();
  expect(broken.handle({ type: "brief.convert", discussionId: "plan" })).toEqual({ status: "rejected", reason: "failed" });
  expect(broken.records).toContain("brief.convert-failed:");
  // Nothing is written over an original that could not be converted.
  expect(broken.handle({ type: "brief.save", discussionId: "plan", brief: { ...shown, goal: "Mine" } })).toEqual({ status: "rejected", reason: "out-of-date" });
  expect(stored()).toEqual(original);
  await stop(broken.core);

  edit((database) => database.exec("DROP TRIGGER full"));
  const octave = start();
  for (let attempt = 0; attempt < 2; attempt += 1) expect(octave.handle({ type: "brief.convert", discussionId: "plan" })).toEqual({ status: "accepted" });
  expect(octave.events.filter(({ type }) => type === "brief.replaced")).toHaveLength(1);
  expect(octave.workspace().briefs["plan"]!.plan!.outcomes.map(({ id }) => id)).toEqual(["ready-1", "brief-1"]);
});

test("a brief that cannot be read is unknown in the sidebar, and not zero", async () => {
  await createOld("Sound three bells");
  edit((database) => database.exec("UPDATE briefs SET content = '{'"));
  const { outlines } = start().handle({ type: "workspace.get", view: nothing });
  expect(outlines).toEqual({ plan: null });
});

test("an unnamed brief goes by the title of its discussion until its launch", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  octave.approve("first", "Whole prices");
  const title = () => octave.workspace().briefs["plan"]!.plan!.outcomes[0]!.title;
  octave.handle({ type: "discussion.rename", discussionId: "plan", title: "Price tags" });
  expect(title()).toBe("Price tags");
  octave.approve("again", "Whole prices");
  await octave.launch(root, repositoryId, { type: "brief", revisionId: "again" });
  octave.handle({ type: "discussion.rename", discussionId: "plan", title: "Another matter" });
  expect(title()).toBe("Price tags");
});

test("an earlier approval starts as it was approved, and what the person wrote since is a brief of its own", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  octave.approve("first", "Whole prices");
  const saved = octave.workspace().briefs["plan"]!;
  const save = (goal: string) => octave.handle({ type: "brief.save", discussionId: "plan", brief: { ...briefOf(saved, "brief-1"), goal, acceptanceChecks: "No cents" } });
  expect(save("Round every price")).toEqual({ status: "accepted" });
  const plan = () => octave.workspace().briefs["plan"]!.plan!;
  const { run } = await octave.launch(root, repositoryId, { type: "brief", revisionId: "first" });
  run.finish();
  const settled = plan();
  expect(settled).toMatchObject({ current: "brief-2", outcomes: [{ id: "brief-1", title: "About plan", document: "Whole prices" }, { id: "brief-2", title: "Round every price", document: "Round every price\n\n## Acceptance checks\n- No cents" }] });
  expect(octave.handle({ type: "workspace.get", view: nothing }).outlines!["plan"]!.outcomes!.map(({ id, revisionIds }) => [id, revisionIds])).toEqual([["brief-1", ["first"]], ["brief-2", []]]);
  // The approval names the text of its brief again, so the next start of it splits nothing.
  const docs = createShop("docs");
  await octave.core.review.read({ type: "repository.inspect", path: docs });
  const { projectId } = octave.workspace().repositories[0]!;
  octave.handle({ type: "repositories.save", projectId, paths: [root, docs] });
  const other = octave.workspace().repositories.find(({ id }) => id !== repositoryId)!.id;
  expect((await octave.launch(docs, other, { type: "brief", revisionId: "first" }, "launch-2")).run).toBeDefined();
  expect(plan()).toEqual(settled);
});

test("work that comes after a launch is a brief of its own, and goes by its goal", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  octave.approve("first", "Whole prices");
  await octave.launch(root, repositoryId, { type: "brief", revisionId: "first" });
  const write = (goal: string) => {
    const saved = octave.workspace().briefs["plan"]!;
    expect(octave.handle({ type: "brief.save", discussionId: "plan", brief: { ...briefOf(saved, saved.plan!.outcomes[1]?.id), goal } })).toEqual({ status: "accepted" });
    return octave.workspace().briefs["plan"]!.plan!.outcomes.map(({ id, title }) => [id, title]);
  };
  const first = ["brief-1", "About plan"];
  expect(write("Paint")).toEqual([first, ["brief-2", "Paint"]]);
  expect(write("Paint the tags of every shelf in the colors of its season, and keep the old ones")).toEqual([first, ["brief-2", "Paint the tags of every shelf in the colors of its season,…"]]);
  // A name that somebody gave stays.
  const saved = octave.workspace().briefs["plan"]!;
  saved.plan!.outcomes[1]!.title = "Colored tags";
  expect(octave.handle({ type: "brief.save", discussionId: "plan", brief: saved })).toEqual({ status: "accepted" });
  expect(write("Paint the shelves")).toEqual([first, ["brief-2", "Colored tags"]]);
});
