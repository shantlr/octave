import { emptyBrief, type Brief, type BriefRevision, type Implementation } from "@octave/contracts";
import { expect, test } from "vitest";
import { briefProgress, countBriefs, describeCount, openBriefs } from "../src/renderer/brief/progress.ts";
import { discussion } from "./sample-workspace.ts";

const outcome = (id: string) => ({ id, title: `Brief ${id}`, document: `Goal of ${id}.`, requires: [], mockups: [] });
const revision = (id: string, more: Partial<BriefRevision> = {}): BriefRevision => ({ id, discussionId: "d", number: 1, title: "Plan", markdown: "# Plan\n\n## Goal\n\nShow the price.\n", evidence: [], decisions: [], artifacts: [], approvedAt: "", ...more });
const planned = (id: string) => revision(`ready-${id}`, { artifacts: [{ id, kind: "outcome", label: "", revision: null }] });
const work = (revisionId: string, more: object = {}) => ({ isDropped: false, status: "started", completion: null, scope: { type: "brief", revisionId }, ...more }) as unknown as Implementation;
const merged = { completion: { status: "merged" } };
const source = (brief: Brief | undefined, revisions: BriefRevision[] = [], implementations: Implementation[] = []) => ({
  discussions: [discussion("d", { title: "Plan" })], briefs: brief ? { d: brief } : {}, briefWork: { updates: [], drafts: [], revisions }, implementations,
});
const states = (...args: Parameters<typeof source>) => briefProgress(source(...args), "d")!.map(({ state }) => state);
const split: Brief = { ...emptyBrief, goal: "The old text.", plan: { branch: "main", outcomes: [outcome("a"), outcome("b")] } };
const single: Brief = { ...emptyBrief, goal: "Show the price." };

test("a planned brief is open until its implementation starts, also when it is approved", () => {
  expect(states(split)).toEqual(["Draft", "Draft"]);
  expect(states(split, [planned("a"), planned("b")], [work("ready-a", merged)])).toEqual(["Done", "Draft"]);
  expect(openBriefs(source(split, [planned("a"), planned("b")], [work("ready-a", merged)]), "d")).toEqual(["Brief b"]);
  expect(states(split, [planned("a"), planned("b")], [work("ready-a", merged), work("ready-b", { status: "preparing" })])).toEqual(["Done", "Implementing"]);
  expect(states(split, [planned("a"), planned("b")], [work("ready-a", merged), work("ready-b", { isDropped: true })])).toEqual(["Done", "Draft"]);
});

test("every brief has a place that can be opened, also a single one from before there were plans", () => {
  expect(briefProgress(source(split), "d")!.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(briefProgress(source(single), "d")).toEqual([{ id: "brief-1", title: "Plan", requires: [], state: "Draft" }]);
});

test("the text of a single brief stays after its handoff without counting again", () => {
  expect(states(undefined)).toEqual([]);
  expect(states(single)).toEqual(["Draft"]);
  expect(states(single, [revision("one")])).toEqual(["Draft"]);
  expect(states(single, [revision("one")], [work("one")])).toEqual(["Implementing"]);
  expect(states({ ...single, parked: "Later" }, [revision("one")], [work("one", merged)])).toEqual(["Done"]);
});

test("the original brief of a plan counts once, as the work that it became", () => {
  const plan = { ...split.plan!, history: { a: { version: 1, originalRevision: "one" } } };
  expect(states({ ...split, plan }, [revision("one")], [work("one", merged)])).toEqual(["Done", "Draft"]);
});

test("a single brief is open again with another goal or another approval", () => {
  expect(states({ ...single, goal: "Export the prices." }, [revision("one")], [work("one", merged)])).toEqual(["Done", "Draft"]);
  expect(states(single, [revision("one"), revision("two")], [work("one", merged)])).toEqual(["Done", "Draft"]);
  // An approval that was replaced before the handoff is no work of its own.
  expect(states(single, [revision("one"), revision("two")], [work("two", merged)])).toEqual(["Done"]);
});

test("a quick fix is no brief", () => {
  const fix = work("", { ...merged, scope: { type: "goal" } });
  expect(states(undefined, [], [fix])).toEqual([]);
  expect(states(single, [], [fix])).toEqual(["Draft"]);
});

test("an experiment is done once its findings were shared, and never by its merge", () => {
  const experiment = (shares: object[]) => work("ready-a", { scope: { type: "brief", revisionId: "ready-a", experiment: { shares } } });
  expect(states(split, [planned("a")], [experiment([])])).toEqual(["Implementing", "Draft"]);
  expect(states(split, [planned("a")], [experiment([{}, {}])])).toEqual(["Done", "Draft"]);
});

test("a retry counts its brief once, and what failed is not done", () => {
  const failed = work("ready-a", { completion: { status: "failed" } });
  const count = (...implementations: Implementation[]) => countBriefs(briefProgress(source(split, [planned("a"), planned("b")], implementations), "d")!);
  expect(count(failed)).toEqual({ done: 0, total: 2 });
  expect(count({ ...failed, isDropped: true }, work("ready-a", merged))).toEqual({ done: 1, total: 2 });
  // The same brief can be under way in another repository.
  expect(count(work("ready-a", merged), work("ready-a"))).toEqual({ done: 1, total: 2 });
  expect(describeCount(count(work("ready-a", merged)))).toBe("1 of 2 briefs done");
});

test("briefs that nobody could read are unknown, and a discussion without any has none", () => {
  const closed = { ...source(undefined), details: [] };
  expect(briefProgress({ ...closed, outlines: { d: null } }, "d")).toBeUndefined();
  expect(briefProgress({ ...closed, outlines: {} }, "d")).toEqual([]);
});
