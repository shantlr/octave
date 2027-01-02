import { describe, expect, test } from "vitest";
import { experimentProblem, findTakenBranch, InvalidCommandError, isBranchName, openResolution, parseCommand, parsePlan, planProgress, planRows, type BriefRevision, type Implementation, type Plan } from "../src/index.ts";

const outcome = (id: string, requires: string[] = []) => ({ id, title: id, document: `Build ${id}.`, requires, mockups: [] });
const outcomes = [outcome("editor"), outcome("suggestions"), outcome("review", ["editor", "suggestions"])];
const plan: Plan = { branch: "feature/editor", outcomes };
const approved = outcomes.map(({ id }) => ({ id: `approved-${id}`, discussionId: "d", artifacts: [{ id, kind: "outcome", label: id, revision: null }] }) as unknown as BriefRevision);
const run = (id: string, more: object = {}) => ({ isDropped: false, status: "started", completion: null, scope: { type: "brief", revisionId: `approved-${id}` }, ...more }) as unknown as Implementation;
const merged = (id: string, targetRef = "refs/heads/feature/editor", status = "merged") => run(id, { completion: { status, targetRef } });
const rows = (...runs: Implementation[]) => planRows(plan, "d", approved, runs);

test("an experiment needs a question, objective and criteria", () => {
  const draft = "## Question\nIs it faster?\n## Objective\nSave time.\n## Judging criteria\n";
  expect(experimentProblem(draft)).toContain("Judging criteria");
  expect(experimentProblem(draft + "- Seconds saved")).toBeUndefined();
  expect(() => parsePlan({ ...plan, outcomes: [{ ...outcome("trial"), type: "unknown" }] })).toThrow("Invalid brief type");
});

test("receipt satisfies only the experiment prerequisite, even with negative findings", () => {
  const typed = parsePlan({ ...plan, outcomes: [{ ...outcomes[0], type: "experiment" }, ...outcomes.slice(1)] });
  expect(parsePlan(JSON.parse(JSON.stringify(typed)))).toEqual(typed);
  const trial = run("editor");
  trial.scope.experiment = { question: "Faster?", revision: 0, started: false, requirements: "", shares: [] };
  const waiting = (...others: Implementation[]) => planRows(typed, "d", approved, [trial, ...others]).at(-1)!.waitingFor;
  expect(waiting()).toEqual(["editor", "suggestions"]);
  trial.scope.experiment.shares.push({ submissionId: "one", findings: "Slower.", note: "" });
  expect(waiting()).toEqual(["suggestions"]);
  expect(waiting(merged("suggestions"))).toEqual([]);
});

test("only names that Git accepts can be planned", () => {
  for (const name of ["feature/editor", "main", "fix-1", "a/b/c", "größe"]) expect(isBranchName(name), name).toBe(true);
  for (const name of ["", " ", "a b", "/a", "a/", "a//b", "-a", ".a", "a/.b", "a.", "a..b", "a.lock", "a.lock/b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{1}", "HEAD", "a\n", 3, undefined]) expect(isBranchName(name), String(name)).toBe(false);
});

test("a name is taken when Git cannot keep both branches", () => {
  const existing = ["main", "feature/editor", "release"];
  expect(findTakenBranch("feature/composer", existing)).toBeUndefined();
  expect(findTakenBranch("feature/editor", existing)).toBe("feature/editor");
  expect(findTakenBranch("Feature/Editor", existing)).toBe("feature/editor");
  expect(findTakenBranch("feature", existing)).toBe("feature/editor");
  expect(findTakenBranch("release/two", existing)).toBe("release");
});

test("a plan keeps the destination that the person chose, and refuses a broken one", () => {
  const destination = { kind: "new" as const, repositoryId: "repository" };
  expect(parsePlan({ ...plan, destination })).toEqual({ ...plan, destination });
  expect(parsePlan(plan)).not.toHaveProperty("destination");
  for (const broken of [null, {}, { kind: "other", repositoryId: "repository" }, { kind: "new", repositoryId: "" }]) expect(() => parsePlan({ ...plan, destination: broken })).toThrow("Invalid destination");
});

describe("the progress of a shared branch", () => {
  const waiting = (...runs: Implementation[]) => rows(...runs).find(({ node }) => node.id === "review")!.waitingFor;

  test("a brief waits until everything that it needs is on the branch or in main", () => {
    expect(waiting()).toEqual(["editor", "suggestions"]);
    expect(waiting(merged("editor"), run("suggestions"))).toEqual(["suggestions"]);
    expect(waiting(merged("editor"), merged("suggestions", "refs/heads/main"))).toEqual([]);
    expect(waiting(merged("editor"), merged("suggestions", "refs/heads/other"))).toEqual(["suggestions"]);
  });

  test("drafts do not hold up the final merge, and work under way does", () => {
    const canMerge = (...runs: Implementation[]) => planProgress(rows(...runs)).canMerge;
    expect(canMerge()).toBe(false);
    expect(canMerge(run("editor"))).toBe(false);
    expect(canMerge(merged("editor"))).toBe(true);
    expect(canMerge(merged("editor"), run("suggestions"))).toBe(false);
    expect(canMerge(merged("editor"), merged("suggestions", undefined, "failed"))).toBe(false);
    expect(canMerge(merged("editor"), merged("suggestions"))).toBe(true);
    expect(canMerge(merged("editor"), run("suggestions", { isDropped: true }))).toBe(true);
    expect(planProgress(rows(merged("editor"), merged("suggestions"))).drafts.map(({ node }) => node.id)).toEqual(["review"]);
  });
});

test("only the core can launch the work that resolves conflicts", () => {
  for (const command of [{ type: "feature.look", discussionId: "d" }, { type: "feature.resolve", discussionId: "d", launchId: "l" }]) {
    expect(parseCommand(command)).toEqual(command);
    expect(() => parseCommand({ ...command, commit: "a" })).toThrow(InvalidCommandError);
  }
  const launch = { type: "implementation.launch", launchId: "l", repositoryId: "r", baseRef: "refs/heads/feature/editor", base: "a".repeat(40), selection: { backendId: "codex", modelId: null, thinkingId: null }, setupCommand: null };
  const source = { type: "goal", goal: "Merge main", discussionId: "d" };
  expect(parseCommand({ ...launch, source })).toMatchObject({ source });
  expect(() => parseCommand({ ...launch, source: { ...source, conflict: { commit: "a".repeat(40) } } })).toThrow(InvalidCommandError);
});

test("one resolution is open until it is merged or dropped, and it is no brief", () => {
  const work = (more: object = {}) => ({ planningDiscussionId: "d", isDropped: false, status: "started", completion: null, scope: { type: "goal", conflict: { commit: "a" } }, ...more }) as unknown as Implementation;
  const open = work();
  expect(openResolution("d", [merged("editor"), open, work({ planningDiscussionId: "other" })])).toBe(open);
  expect(openResolution("d", [work({ completion: { status: "merging" } })])).toBeDefined();
  expect(openResolution("d", [work({ isDropped: true }), work({ completion: { status: "merged" } }), work({ scope: { type: "goal" } })])).toBeUndefined();
  expect(rows(merged("editor"), open).filter(({ run }) => run)).toHaveLength(1);
  expect(planProgress(rows(merged("editor"), open)).canMerge).toBe(true);
});
