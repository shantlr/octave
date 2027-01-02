import { join } from "node:path";
import { emptyBrief, parsePlan, renderBrief, splittingRule, type Outcome } from "@octave/contracts";
import { expect, test } from "vitest";
import { fixtureIds } from "../../src/scenarios.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { createRepository, git } from "../support/repository.ts";
import { addRepository, commit, eventually, launch } from "./fixture.ts";
import { direct, folder, merge, open } from "./setup.ts";

function feature(id: string, requires: string[] = []): Outcome {
  return { id, title: id, requires, mockups: [], document: "Update " + id + ".ts" };
}

test("a diamond accepts two parallel outcomes and rejects cycles and dangling edges", () => {
  const outcomes = [feature("review", ["editor", "suggestions"]), feature("editor", ["merge"]), feature("suggestions", ["merge"]), feature("merge")];
  const parse = () => parsePlan({ branch: "main", outcomes });
  expect(parse().outcomes.map(n => n.id)).toEqual(["merge","editor","suggestions","review"]);
  outcomes[3]!.requires = ["review"];
  expect(parse).toThrow("The prerequisites form a cycle");
  outcomes.pop();
  expect(parse).toThrow('requires "merge", which is not in the plan');
});

test("agents can find and contact a parallel implementation while another outcome stays blocked", async () => {
  const app = open();
  Object.assign(app.agent, { offersTool: () => true });
  const root = createRepository(join(folder, "shop"), { "price.txt": "12" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  git(root, "branch", "feature");
  const [repo] = await addRepository(app, root);
  await app.complete({ type: "delivery.save", repositoryId: repo!, delivery: direct });
  const discussionId = fixtureIds.diagnostics;
  const outcomes = [feature("merge"), feature("editor", ["merge"]), feature("suggestions", ["merge"]), feature("review", ["editor", "suggestions"])];
  const plan = { branch: "main", outcomes };
  const submit = (target: string, submissionId: string) => app.handle({ type: "message.submit", discussionId: target, submissionId, text: "Check format", selection: sampleSelection });
  app.agent.waits = true;
  submit(discussionId, "planning");
  const tool = app.agent.runs.at(-1)!.coordinationTool!;
  const version = JSON.parse(tool.call({}).text).version;
  expect(tool.call({ version, plan }).isError).toBe(false);
  expect(tool.call({ version, plan }).isError).toBe(true);
  app.agent.open.pop()!();
  app.agent.waits = false;
  const approve = (node: Outcome) => {
    const { projects, discussions, decisions, briefs } = app.workspace();
    const brief = { ...emptyBrief, goal: node.document, agentVersion: briefs[discussionId]!.agentVersion, artifacts: [{ kind: "outcome", id: node.id, label: node.title, revision: null }] };
    const markdown = renderBrief({ discussion: discussions.find(d => d.id === discussionId)!, projects, decisions, brief });
    return app.handle({ type: "brief.approve", discussionId, revisionId: node.id, brief, markdown }).status;
  };
  expect(approve(outcomes[2]!)).toBe("rejected");
  expect(approve(outcomes[0]!)).toBe("accepted");
  const start = (revisionId: string) => launch(app, repo!, { source: { type: "brief", revisionId } });
  const sibling = outcomes[3]!;
  sibling.document += " and test";
  expect(app.handle({ type: "brief.save", discussionId, brief: { ...app.workspace().briefs[discussionId]!, plan } }).status).toBe("accepted");
  const first = await start("merge");
  expect(await app.complete({ type: "completion.choose-target", discussionId: first.discussionId, targetRef: "refs/heads/feature" })).toMatchObject({ status: "rejected" });
  expect(approve(outcomes[1]!)).toBe("rejected");
  commit(first.checkout, { "format.txt": "UTF-8" });
  expect((await merge(app, first.discussionId)).status).toBe("merged");
  expect(approve(outcomes[2]!)).toBe("accepted");
  const suggestions = await start("suggestions");
  expect(approve(outcomes[1]!)).toBe("accepted");
  const editor = await start("editor");
  app.agent.waits = true;
  submit(suggestions.discussionId, "ask");
  const latest = () => app.agent.runs.at(-1)!;
  await eventually(() => latest().submissionId === "ask", "question");
  expect(latest().briefEdit).toContain('"relation":"parallel"');
  expect(latest().briefEdit).toContain('"relation":"dependent"');
  expect(latest().briefEdit).toContain('"relation":"prerequisite"');
  const address = app.found(editor.discussionId).id;
  expect(JSON.parse(latest().coordinationTool!.call({ query: "editor.ts" }).text)[0].address).toBe(address);
  expect(latest().coordinationTool!.call({ address, message: "What shape?" }).isError).toBe(false);
  await eventually(() => latest().prompt.includes("What shape?"), "delivery");
  expect(latest().discussionId).toBe(editor.discussionId);
  expect(latest().coordinationTool!.call({ address: app.found(suggestions.discussionId).id, message: "Plain text" }).isError).toBe(false);
  app.agent.open.pop()!();
  app.agent.open.pop()!();
  await eventually(() => latest().prompt.includes("Plain text"), "reply");
  expect(latest().discussionId).toBe(suggestions.discussionId);
  app.agent.open.pop()!();
  await eventually(() => app.released.has(app.found(suggestions.discussionId).id), "checkout");
  commit(editor.checkout, { "editor.txt": "editor" });
  commit(suggestions.checkout, { "suggestions.txt": "suggestions" });
  expect((await merge(app, editor.discussionId)).status).toBe("merged");
  expect(approve(outcomes[3]!)).toBe("rejected");
  expect((await merge(app, suggestions.discussionId)).status).toBe("merged");
  expect(approve(outcomes[3]!)).toBe("accepted");
  expect(app.workspace().implementations).toHaveLength(3);
}, 90000);

test("an unrelated API implementation can answer a client without sharing sessions", async () => {
  const app = open();
  Object.assign(app.agent, { offersTool: () => true });
  const [repo] = await addRepository(app, createRepository(join(folder, "client"), { "client.txt": "list" }));
  const path = createRepository(join(folder, "api"), { "api.txt": "items" });
  await app.core.review.read({ type: "repository.inspect", path });
  app.handle({ type: "repositories.save", projectId: fixtureIds.oes, paths: [path] });
  const apiRepo = app.workspace().repositories.find(item => item.path === path)!;
  const api = await launch(app, apiRepo.id, { source: { type: "goal", goal: "Item response format", discussionId: null } });
  const client = await launch(app, repo!);
  app.agent.waits = true;
  app.handle({ type: "message.submit", discussionId: client.discussionId, submissionId: "client", text: "Check format", selection: sampleSelection });
  const latest = () => app.agent.runs.at(-1)!;
  await eventually(() => latest().submissionId === "client", "client");
  const tool = latest().coordinationTool!;
  const [match] = JSON.parse(tool.call({ query: "Item response" }).text);
  expect(match).toMatchObject({ rank: 2, address: app.found(api.discussionId).id });
  expect(tool.call({ address: match.address, message: "What shape?" }).isError).toBe(false);
  await eventually(() => latest().discussionId === api.discussionId, "API question");
  expect(latest().coordinationTool!.call({ address: app.found(client.discussionId).id, message: "Array" }).isError).toBe(false);
  app.agent.open.pop()!();
  app.agent.open.pop()!();
  await eventually(() => latest().prompt.includes("Array"), "client reply");
  expect(latest().discussionId).toBe(client.discussionId);
  expect(latest().workspace?.path).toBe(client.checkout);
  for (const words of ["What shape?", "Array"]) {
    expect(app.workspace().entries.find(entry => entry.text.includes(words))?.role).toBe("peer");
  }
  app.agent.open.pop()!();
});

test("a launched single brief retains its identity when the discussion grows", async () => {
  const app = open();
  const root = createRepository(join(folder, "shop"), { "price.txt": "12" });
  git(root, "branch", "feature");
  const [repo] = await addRepository(app, root);
  const discussionId = fixtureIds.diagnostics;
  const { projects, discussions, decisions } = app.workspace();
  const brief = { ...emptyBrief, goal: "Keep the price visible" };
  const markdown = renderBrief({ discussion: discussions.find(d => d.id === discussionId)!, projects, decisions, brief });
  expect(app.handle({ type: "brief.approve", discussionId, revisionId: "price", brief, markdown }).status).toBe("accepted");
  const work = await launch(app, repo!, { source: { type: "brief", revisionId: "price" }, baseRef: "refs/heads/feature" });
  const plan = { branch: "feature", outcomes: [feature("export"), { ...app.workspace().briefs[discussionId]!.plan!.outcomes[0]! }] };
  const save = () => app.handle({ type: "brief.save", discussionId, brief: { ...app.workspace().briefs[discussionId]!, plan } });
  expect(save().status).toBe("accepted");
  expect(app.workspace().briefs[discussionId]?.plan?.outcomes.map(({ id }) => id)).toEqual(["export", "brief-1"]);
  plan.outcomes[1]!.document = "Replace the scope";
  expect(save().status).toBe("rejected");
  expect(app.found(work.discussionId).scope.markdown).toBe(markdown);
  expect(await app.complete({ type: "completion.choose-target", discussionId: work.discussionId, targetRef: "refs/heads/main" })).toMatchObject({ status: "rejected" });
});

test("three briefs become one in a single update, and an approval from before cannot start anything", async () => {
  const app = open();
  Object.assign(app.agent, { offersTool: () => true });
  const [repo] = await addRepository(app, createRepository(join(folder, "shop"), { "price.txt": "12" }));
  const discussionId = fixtureIds.diagnostics;
  for (const id of ["palette", "slider"]) app.handle({ type: "design.add", revisionId: id, discussionId, title: id, html: "<p>" + id + "</p>", source: { kind: "paste" }, place: { type: "separate" } });
  const direction = (id: string) => app.workspace().designs.revisions.find(page => page.id === id)!.directionId;
  app.agent.waits = true;
  app.handle({ type: "message.submit", discussionId, submissionId: "merge", text: "Let's do everything in one go", selection: sampleSelection });
  const tool = app.agent.runs.at(-1)!.coordinationTool!;
  for (const words of [tool.description, app.agent.runs.at(-1)!.briefEdit]) expect(words).toContain(splittingRule);
  const version = () => app.workspace().briefs[discussionId]?.agentVersion ?? 0;
  const put = (outcomes: Outcome[], at = version(), branch = "main") => tool.call({ version: at, plan: { branch, outcomes } });
  const color = { ...feature("color"), mockups: [direction("palette")] };
  const size = { ...feature("size", ["color"]), mockups: [direction("slider")], document: "Set the size\n\n## Open questions\n- Which steps?" };
  const reset = feature("reset");
  expect(put([color, size, reset]).isError).toBe(false);

  const approve = (node: Outcome, revisionId: string) => {
    const { projects, discussions, decisions } = app.workspace();
    const brief = { ...emptyBrief, goal: node.document, agentVersion: version(), artifacts: [{ kind: "outcome" as const, id: node.id, label: node.title, revision: null }] };
    const markdown = renderBrief({ discussion: discussions.find(d => d.id === discussionId)!, projects, decisions, brief });
    return app.handle({ type: "brief.approve", discussionId, revisionId, brief, markdown }).status;
  };
  expect(approve(reset, "reset-approved")).toBe("accepted");

  // What a merge leaves behind is named, and a second update can add it.
  const forgetful = put([{ ...reset, document: "Update everything" }]);
  expect(forgetful.isError).toBe(false);
  expect(JSON.parse(forgetful.text).notCarriedOver).toEqual({ openQuestions: ["Which steps?"], mockups: [direction("palette"), direction("slider")] });
  expect(put([color, size, reset]).isError).toBe(false);
  expect(approve(reset, "reset-again")).toBe("accepted");
  const stale = version();
  const merged = { ...reset, title: "Palette", mockups: [direction("palette"), direction("slider")], document: "Update color.ts, reset.ts and the size\n\n## Open questions\n- Which steps?" };
  const result = put([merged]);
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text)).toMatchObject({ plan: { branch: "main", outcomes: [merged] } });
  expect(JSON.parse(result.text).notCarriedOver).toBeUndefined();
  expect(app.workspace().briefs[discussionId]!.plan!.outcomes).toEqual([merged]);

  const start = (revisionId: string) => app.handle({ type: "implementation.launch", launchId: "launch-" + revisionId, source: { type: "brief", revisionId }, repositoryId: repo!, baseRef: "refs/heads/main", targetRef: "refs/heads/main", base: git(join(folder, "shop"), "rev-parse", "HEAD").trim(), selection: sampleSelection, setupCommand: "" });
  for (const revisionId of ["reset-approved", "reset-again"]) expect(start(revisionId)).toMatchObject({ status: "rejected", reason: "unknown-brief" });
  expect(app.workspace().implementations).toHaveLength(0);

  const outdated = put([merged], stale);
  expect(outdated).toMatchObject({ isError: true });
  expect(outdated.text).toContain(`The version ${stale} is outdated. The current version is ${version()}.`);
  expect(put([{ ...merged, requires: ["size"] }]).text).toContain('requires "size", which is not in the plan');
  expect(put([{ ...merged, mockups: ["elsewhere"] }]).text).toContain("elsewhere");

  // Without its open question, the merged brief can be approved and launched. From then on it stays.
  const final = { ...merged, mockups: [], document: "Update all three" };
  expect(put([final, color]).isError).toBe(false);
  expect(approve(final, "merged-approved")).toBe("accepted");
  app.agent.open.pop()!();
  app.agent.waits = false;
  await launch(app, repo!, { source: { type: "brief", revisionId: "merged-approved" } });
  app.agent.waits = true;
  app.handle({ type: "message.submit", discussionId, submissionId: "later", text: "One more", selection: sampleSelection });
  await eventually(() => app.agent.runs.at(-1)!.submissionId === "later", "later");
  const later = app.agent.runs.at(-1)!.coordinationTool!;
  const change = (outcomes: Outcome[], branch = "main") => later.call({ version: version(), plan: { branch, outcomes } });
  expect(change([color])).toMatchObject({ isError: true, text: expect.stringContaining('"Palette" (reset) is already launched and cannot be removed') });
  expect(change([{ ...final, document: "Something else" }, color])).toMatchObject({ isError: true, text: expect.stringContaining('"Palette" (reset) is already launched and cannot be changed') });
  expect(change([final, color], "feature").text).toContain("the branch has to stay main");
  // What was not launched can still go.
  expect(change([final]).isError).toBe(false);
  expect(app.workspace().briefs[discussionId]!.plan!.outcomes).toEqual([final]);
  app.agent.open.pop()!();
}, 90000);
