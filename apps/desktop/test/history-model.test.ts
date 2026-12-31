import { emptyBrief, type HistoryMatch, type Implementation } from "@octave/contracts";
import { expect, test } from "vitest";
import { dayOf, findWork, labelsOf, listWork, markWords, passesFilter, plainLine, sessionsOf, wordsIn, type Work } from "../src/renderer/history/history-model.ts";
import { discussion } from "./sample-workspace.ts";

const merged = { completion: { status: "merged" } };
const work = (discussionId: string, planningDiscussionId: string | null, more: object = {}) =>
  ({ id: `work-${discussionId}`, discussionId, planningDiscussionId, isDropped: false, completion: null, scope: { type: "goal", title: discussionId, markdown: "Show the price." }, ...more }) as unknown as Implementation;
const closed = (id: string, hour: number, more: object = {}) => discussion(id, { closedAt: `2026-03-01T${String(hour).padStart(2, "0")}:00:00.000Z`, ...more });
const list = (discussions: ReturnType<typeof discussion>[], implementations: Implementation[] = [], briefs = {}) => listWork({ discussions, implementations, briefs }, "p");
const ids = (works: Work[]) => works.map((item) => sessionsOf(item).map(({ id }) => id));
const labels = (item: Work) => sessionsOf(item).map(labelsOf);

test("a discussion and all of its implementations are one entry, each with its own outcome", () => {
  const works = list(
    [closed("plan", 9), closed("first", 8), closed("second", 7), closed("third", 6), closed("talk", 10)],
    [work("first", "plan", merged), work("second", "plan", { isDropped: true }), work("third", "plan")],
  );
  expect(ids(works)).toEqual([["talk"], ["plan", "first", "second", "third"]]);
  expect(labels(works[0]!)).toEqual([["Discussed"]]);
  // Work that ended in no known way is not called merged.
  expect(labels(works[1]!)).toEqual([[], ["Merged"], ["Dropped"], ["Closed"]]);
});

test("one closed session is enough, and what is still open says so", () => {
  const openWork = list([closed("plan", 9), discussion("first"), discussion("second")], [work("first", "plan"), work("second", "plan", merged)]);
  expect(ids(openWork)).toEqual([["plan", "first", "second"]]);
  expect(labels(openWork[0]!)).toEqual([[], ["Open"], ["Merged", "Open"]]);

  const openTalk = list([discussion("plan"), closed("first", 9)], [work("first", "plan", { isDropped: true })]);
  expect(ids(openTalk)).toEqual([["plan", "first"]]);
  expect(labels(openTalk[0]!)).toEqual([["Open"], ["Dropped"]]);

  expect(list([discussion("plan"), discussion("first")], [work("first", "plan")])).toEqual([]);
});

test("a merge that did not finish is no merge", () => {
  for (const status of ["merging", "uncertain"]) expect(labels(list([closed("fix", 9)], [work("fix", null, { completion: { status } })])[0]!)).toEqual([["Closed"]]);
});

test("every closed session of the project is there, also without a discussion around it", () => {
  const focus = { mainId: "plan", question: "Which one?" };
  const works = list(
    [closed("fix", 9), closed("next", 8), closed("lost", 7), discussion("plan"), closed("thread", 6, { focus }), discussion("open-thread", { focus }), closed("linked", 5, { homeProjectId: "q", linkedProjectIds: ["p"] }), closed("foreign", 4, { homeProjectId: "q" })],
    // As in the sidebar, work that started from other work stands on its own. The discussion of the last one is gone.
    [work("fix", null, merged), work("next", "fix"), work("lost", "gone")],
  );
  expect(ids(works)).toEqual([["fix"], ["next"], ["lost"], ["plan", "thread"], ["linked"]]);
  expect(works[3]!.below[0]).toMatchObject({ kind: "thread", outcome: undefined });
});

test("an implementation in another project brings its discussion along", () => {
  expect(ids(list([closed("plan", 9, { homeProjectId: "q" }), closed("first", 8)], [work("first", "plan")]))).toEqual([["plan", "first"]]);
});

test("an entry stands where its last session was closed", () => {
  const works = list([closed("plan", 6), closed("first", 11), closed("talk", 9)], [work("first", "plan")]);
  expect(works.map(({ main, closedAt }) => [main.id, closedAt.slice(11, 13)])).toEqual([["plan", "11"], ["talk", "09"]]);
});

test("an implementation is called by its title only when that says something new", () => {
  const works = list([closed("plan", 9), closed("a", 9, { title: "plan" }), closed("b", 9, { title: "Storage" })], [work("a", "plan"), work("b", "plan")]);
  expect(works[0]!.below.map(({ name }) => name)).toEqual(["Implementation", "Storage"]);
});

test("the goal comes from the brief, a plan or the scope", () => {
  const plan = { branch: "main", outcomes: [{ id: "a", title: "A", document: "Show the **total**.\n\n## Acceptance checks\n- One", requires: [], mockups: [] }] };
  const goalOf = (brief?: object) => list([closed("plan", 9)], [], brief ? { plan: { ...emptyBrief, ...brief } } : {})[0]!.goal;
  expect(goalOf()).toBeUndefined();
  expect(goalOf({ goal: "Show the price.\n\nAnd more." })).toBe("Show the price.");
  expect(goalOf({ goal: "Old", plan })).toBe("Show the total.");
  const scope = { type: "brief", title: "Price", markdown: "# Price\n\nProject: Shop\n\n## Goal\n\nShow the price.\n\n## Acceptance checks\n\n- One\n" };
  expect(list([closed("fix", 9)], [work("fix", null, { scope })])[0]!.goal).toBe("Show the price.");
  expect(list([closed("fix", 9)], [work("fix", null)])[0]!.goal).toBe("Show the price.");
});

test("a line has the first words and no Markdown", () => {
  expect(plainLine("\n---\n\n## The [price](https://example.com)\nof `total`\n\nMore")).toBe("The price of total");
  expect(plainLine("- one\n- two")).toBe("one two");
  expect(plainLine("snake_case stays, 2 * 3 too")).toBe("snake_case stays, 2 * 3 too");
});

test("an outcome filters whole entries", () => {
  const works = list([closed("plan", 9), closed("a", 9), closed("b", 9), closed("talk", 8)], [work("a", "plan", merged), work("b", "plan", { isDropped: true })]);
  const passing = (filter: "All" | "Merged" | "Dropped" | "Discussed") => works.filter((item) => passesFilter(item, filter)).map(({ main }) => main.id);
  expect(passing("All")).toEqual(["plan", "talk"]);
  expect(passing("Merged")).toEqual(["plan"]);
  expect(passing("Dropped")).toEqual(["plan"]);
  expect(passing("Discussed")).toEqual(["talk"]);
});

test("a search finds titles, the line below them and messages of every session", () => {
  const works = list([closed("plan", 9, { title: "Runner storage" }), closed("a", 9, { title: "Cleanup" }), closed("talk", 8, { title: "Names" })], [work("a", "plan")]);
  const lines: Record<string, string> = { plan: "Free the disk", talk: `${"Long ".repeat(60)}ending with an archive` };
  const match: HistoryMatch = { discussionId: "a", entryId: "m1", passage: [{ text: "checkout", isMatch: true }] };
  const find = (query: string, matches = new Map<string, HistoryMatch>()) => findWork(works, wordsIn(query), matches, ({ main }) => lines[main.id]!).map(({ work: { main }, hits }) => [main.id, [...hits.keys()]]);
  expect(find("STORAGE runner")).toEqual([["plan", []]]);
  expect(find("cleanup")).toEqual([["plan", []]]);
  expect(find("disk")).toEqual([["plan", ["plan"]]]);
  expect(find("checkout", new Map([["a", match]]))).toEqual([["plan", ["a"]]]);
  expect(find("checkout names")).toEqual([]);
  const [found] = findWork(works, ["archive"], new Map(), ({ main }) => lines[main.id]!);
  const passage = found!.hits.get("talk")!.passage;
  expect(passage.find(({ isMatch }) => isMatch)?.text).toBe("archive");
  expect(passage.map(({ text }) => text).join("").length).toBeLessThan(120);
});

test("marks keep the text as it was", () => {
  expect(markWords("Run the runner", ["run", "runner"])).toEqual([{ text: "Run", isMatch: true }, { text: " the ", isMatch: false }, { text: "runner", isMatch: true }]);
  expect(markWords("a.b (c)", wordsIn("(c) .*"))).toEqual([{ text: "a.b (", isMatch: false }, { text: "c", isMatch: true }, { text: ")", isMatch: false }]);
});

test("days have the names that people use for them", () => {
  const now = new Date(2026, 2, 1, 0, 30);
  const day = (...date: [number, number, number, number]) => dayOf(new Date(...date).toISOString(), now);
  expect(day(2026, 2, 1, 0)).toBe("Today");
  expect(day(2026, 1, 28, 0)).toBe("Yesterday");
  expect(day(2026, 1, 27, 23)).toBe("27 February");
  expect(day(2025, 11, 31, 12)).toBe("31 December 2025");
});
