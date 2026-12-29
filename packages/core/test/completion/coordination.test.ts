import { join } from "node:path";
import { emptyBrief, parsePlan, renderBrief, type Outcome } from "@octave/contracts";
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
  expect(parse).toThrow();
  outcomes.pop();
  expect(parse).toThrow();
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
  const plan = { branch: "feature", outcomes: [feature("export"), { ...feature("ready-1"), document: brief.goal }] };
  const save = () => app.handle({ type: "brief.save", discussionId, brief: { ...app.workspace().briefs[discussionId]!, plan } });
  expect(save().status).toBe("accepted");
  expect(app.workspace().briefs[discussionId]?.plan?.history?.["ready-1"]?.originalRevision).toBe("price");
  plan.outcomes[1]!.document = "Replace the scope";
  expect(save().status).toBe("rejected");
  expect(app.found(work.discussionId).scope.markdown).toBe(markdown);
  expect(await app.complete({ type: "completion.choose-target", discussionId: work.discussionId, targetRef: "refs/heads/main" })).toMatchObject({ status: "rejected" });
});
