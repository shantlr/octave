import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { briefOf, designFlows, designReference, emptyBrief, renderBrief, type ArtifactReference, type Brief, type CoreCommand, type DesignPlace } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

const { diagnostics, checkout } = fixtureIds;
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-brief-design-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

function start() {
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent, record: () => {}, onEvent: () => {} });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const markdown = (brief: Brief) => {
    const { discussions, projects, decisions } = handle({ type: "workspace.get" });
    return renderBrief({ discussion: discussions.find(({ id }) => id === diagnostics)!, projects, decisions, brief });
  };
  const reference = (id: string) => designReference(core.designOf(id)!, core.designOf(id)!.label);
  return {
    core,
    agent,
    handle,
    markdown,
    reference,
    plan: () => handle({ type: "workspace.get" }).briefs[diagnostics],
    brief: () => {
      const saved = handle({ type: "workspace.get" }).briefs[diagnostics];
      return saved && briefOf(saved, saved.plan?.current);
    },
    add: (revisionId: string, place: DesignPlace = { type: "separate" }, discussionId: string = diagnostics) => handle({ type: "design.add", revisionId, discussionId, title: revisionId, html: `<p>${revisionId}</p><script>1</script>`, source: { kind: "paste" }, place }),
    approveDesign: (revisionId: string) => handle({ type: "design.approve", approvalId: `approval-${revisionId}`, revisionId }),
    save: (brief: Brief) => handle({ type: "brief.save", discussionId: diagnostics, brief }),
    freeze: (revisionId: string, brief: Brief) => handle({ type: "brief.approve", discussionId: diagnostics, revisionId, brief, markdown: markdown(brief) }),
    bundle: (revisionId: string) => handle({ type: "brief.bundle", revisionId }),
  };
}

const withArtifacts = (...artifacts: ArtifactReference[]): Brief => ({ ...emptyBrief, goal: "Goal", artifacts });

test("an approved brief keeps its text and its design after another design is approved, also after a restart", () => {
  const first = start();
  first.add("one");
  first.approveDesign("one");
  const brief = withArtifacts(first.reference("one"));
  expect(first.save(brief)).toEqual({ status: "accepted" });
  expect(first.freeze("ready", brief)).toEqual({ status: "accepted" });
  const frozen = first.markdown(brief);
  expect(frozen).toContain("## Artifacts\n\n- A1 (design direction-one, revision one)");

  first.add("two");
  first.approveDesign("two");
  // The later approval leaves the approved brief alone and joins the draft, which has to be looked at again.
  const pages = [first.reference("one"), first.reference("two")];
  expect(first.plan()).toMatchObject({ plan: { outcomes: [{ id: "brief-1", document: "Goal", mockups: pages.map(({ id }) => id) }] } });
  expect(first.freeze("ready-2", brief)).toEqual({ status: "rejected", reason: "out-of-date" });
  const next = { ...first.brief()!, goal: "Changed", artifacts: [...first.brief()!.artifacts, ...pages] };
  expect(first.save(next)).toEqual({ status: "accepted" });
  expect(first.freeze("ready-2", next)).toEqual({ status: "accepted" });
  first.core.close();

  const again = start();
  expect(again.bundle("ready")).toMatchObject({ status: "loaded", bundle: { brief: { markdown: frozen, number: 1 }, design: { id: "one", label: "A1", html: "<p>one</p><script>1</script>", isApproved: true } } });
  expect(again.bundle("ready-2")).toMatchObject({ status: "loaded", bundle: { brief: { number: 2 }, designs: [{ id: "one" }, { id: "two", label: "B1" }] } });
  again.core.close();
});

test("the mockup of a brief is the page of its approval, and never a later one", () => {
  const octave = start();
  octave.add("one");
  expect(octave.freeze("plain", withArtifacts())).toEqual({ status: "accepted" });
  octave.approveDesign("one");
  const brief = octave.brief()!;
  expect(octave.freeze("ready", { ...brief, artifacts: [...brief.artifacts, octave.reference("one")] })).toEqual({ status: "accepted" });
  octave.core.close();
  const change = (statement: string) => {
    const database = new DatabaseSync(join(folder, "octave.db"));
    database.exec(statement);
    database.close();
  };
  const read = (revisionId: string) => {
    const { core } = start();
    const result = core.handle({ type: "brief.mockup", revisionId });
    core.close();
    return result;
  };
  const approved = { status: "loaded", html: "<p>one</p><script>1</script>", isInteractive: false };
  const missing = { status: "rejected", reason: "missing-design" };
  change("UPDATE design_revisions SET html = '<p>later</p>'");
  expect(read("ready")).toEqual(approved);
  expect(read("plain")).toEqual(missing);
  expect(read("nothing")).toEqual({ status: "rejected", reason: "unknown-brief" });

  // Older briefs have no copy. A pasted page never changes, but one of the workspace can have.
  change("DROP TRIGGER brief_revisions_stay; UPDATE brief_revisions SET mockup_html = NULL; UPDATE design_revisions SET html = '<p>one</p><script>1</script>'");
  expect(read("ready")).toEqual(approved);
  change(`UPDATE design_revisions SET studio_path = 'studio/one', studio_digest = '${"a".repeat(64)}'`);
  expect(read("ready")).toEqual(missing);
});

test("a brief without a design needs none", () => {
  const octave = start();
  expect(octave.freeze("ready", withArtifacts())).toEqual({ status: "accepted" });
  expect(octave.bundle("ready")).toMatchObject({ status: "loaded", bundle: { brief: { artifacts: [{ kind: "outcome" }] }, design: null } });
  expect(octave.bundle("nothing")).toEqual({ status: "rejected", reason: "unknown-brief" });
  // Other kinds are not the business of the Studio.
  const other = { id: "log", kind: "recording", label: "Log", revision: null };
  expect(octave.save(withArtifacts(other))).toEqual({ status: "accepted" });
  octave.core.close();
});

test("a window cannot put a design into a brief that does not belong there", () => {
  const octave = start();
  octave.add("own");
  octave.add("next", { type: "iterate", baseId: "own" });
  octave.add("foreign", { type: "separate" }, checkout);
  octave.approveDesign("own");
  octave.approveDesign("foreign");
  const own = octave.reference("own");
  const foreign = octave.reference("foreign");
  const wrong: [string, ArtifactReference[]][] = [
    ["of another discussion", [foreign]],
    ["of another discussion behind an own direction", [{ ...foreign, id: own.id }]],
    ["never approved", [octave.reference("next")]],
    ["unknown", [{ ...own, revision: "nothing" }]],
    ["without a revision", [{ ...own, revision: null }]],
    ["with another direction", [{ ...own, id: "direction-next" }]],
    ["with another name", [{ ...own, label: "A2" }]],
    ["twice", [own, own]],
  ];
  for (const [name, artifacts] of wrong) {
    const brief = withArtifacts(...artifacts);
    expect(octave.freeze("ready", brief), name).toEqual({ status: "rejected", reason: "unknown-design" });
  }
  expect(octave.plan()).toBeUndefined();
  // A save has the words alone. The designs of a brief are its links, and a link has to be of this discussion.
  for (const [, artifacts] of wrong) octave.save(withArtifacts(...artifacts));
  expect(octave.plan()!.plan!.outcomes.map(({ mockups }) => mockups)).toEqual([[own.id]]);
  expect(JSON.stringify(octave.plan())).not.toContain(foreign.id);
  const { plan, ...rest } = octave.plan()!;
  expect(octave.save({ ...rest, plan: { ...plan!, outcomes: [{ ...plan!.outcomes[0]!, mockups: [foreign.id] }] } }).status).toBe("rejected");
  expect(octave.handle({ type: "workspace.get" }).briefWork.revisions).toEqual([]);
  expect(octave.bundle("ready")).toEqual({ status: "rejected", reason: "unknown-brief" });
  octave.core.close();
});

test("a suggestion cannot bring a foreign design either", () => {
  const octave = start();
  octave.add("foreign", { type: "separate" }, checkout);
  octave.approveDesign("foreign");
  octave.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "hello", text: "Show why it stopped.", selection: sampleSelection });
  for (let step = 0; step < 4; step += 1) octave.agent.deliver(runIdFor("hello"));
  octave.handle({ type: "brief.draft", discussionId: diagnostics, draftId: "draft", selection: sampleSelection, brief: emptyBrief });
  for (let step = 0; step < 2; step += 1) octave.agent.deliver("draft");
  expect(octave.handle({ type: "brief.choose", draftId: "draft", section: "goal", choice: "added", brief: withArtifacts(octave.reference("foreign")) })).toEqual({ status: "accepted" });
  expect(octave.plan()!.plan!.outcomes).toMatchObject([{ document: "Goal", mockups: [] }]);
  octave.core.close();
});

test("a stored brief whose design is gone or belongs elsewhere gives no design", () => {
  const octave = start();
  octave.freeze("ready", withArtifacts());
  octave.add("own");
  octave.approveDesign("own");
  octave.add("foreign", { type: "separate" }, checkout);
  octave.approveDesign("foreign");
  const own = octave.reference("own");
  const foreign = octave.reference("foreign");
  octave.core.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  const insert = database.prepare(`INSERT INTO brief_revisions (id, discussion_id, number, title, markdown, evidence, decisions, artifacts, approved_at) SELECT ?, discussion_id, ?, title, markdown, evidence, decisions, ?, approved_at FROM brief_revisions WHERE id = 'ready'`);
  insert.run("gone", 2, JSON.stringify([{ ...own, revision: "deleted" }]));
  insert.run("elsewhere", 3, JSON.stringify([foreign]));
  database.close();
  const again = start();
  for (const id of ["gone", "elsewhere"]) expect(again.bundle(id)).toEqual({ status: "rejected", reason: "missing-design" });
  again.core.close();
});

test("an agent that drafts gets no page, only a mark where one was", () => {
  const octave = start();
  const text = "Show why it stopped.\n\nThis is the mockup I mean:\n\n```html\n<!doctype html><title>Secret page</title>\n```";
  octave.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "hello", text, selection: sampleSelection });
  for (let step = 0; step < 4; step += 1) octave.agent.deliver(runIdFor("hello"));
  octave.add("own");
  octave.approveDesign("own");
  const read = octave.handle({ type: "brief.inspect", discussionId: diagnostics, selection: sampleSelection, excludedDecisionIds: [], includedNoteIds: [] });
  expect(JSON.stringify(read)).toContain("[HTML left out]");
  octave.handle({ type: "brief.draft", discussionId: diagnostics, draftId: "draft", selection: sampleSelection, brief: withArtifacts(octave.reference("own")) });
  expect(octave.agent.lastDraftPrompt).toContain("Show why it stopped.");
  expect(JSON.stringify(read) + octave.agent.lastDraftPrompt).not.toMatch(/Secret page|doctype|<p>own/);
  octave.core.close();
});

test("a design that got lost does not hold up the words of its brief", () => {
  const octave = start();
  octave.add("own");
  octave.add("other");
  octave.approveDesign("own");
  const own = octave.reference("own");
  octave.save(withArtifacts(own));
  octave.core.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  database.exec(`PRAGMA foreign_keys = OFF; DELETE FROM design_approvals; DELETE FROM design_revisions WHERE id = 'own'`);
  database.close();
  const again = start();
  const changed = { ...withArtifacts(own), goal: "Written afterwards" };
  expect(again.save(changed)).toEqual({ status: "accepted" });
  expect(again.brief()?.goal).toBe("Written afterwards");
  expect(again.freeze("ready", changed)).toEqual({ status: "rejected", reason: "unknown-design" });
  expect(again.freeze("ready", { ...changed, artifacts: [] })).toEqual({ status: "accepted" });
  again.core.close();
});

test("approval follows screen identity across revisions, manual regrouping and restart", () => {
  const app = start();
  app.add("first");
  app.add("second", { type: "iterate", baseId: "first" });
  app.add("alternative", { type: "branch", baseId: "first" });
  app.add("last");
  app.approveDesign("first");
  app.approveDesign("last");
  app.approveDesign("second");
  expect(app.core.designOf("first")!.isApproved).toBe(false);
  expect(app.core.designOf("last")!.isApproved).toBe(true);
  expect(app.core.designOf("alternative")!.isApproved).toBe(false);
  const organize = (revisionId: string, operation: string, target = "") => app.handle({ type: "design.organize", revisionId, operation, target });
  organize("alternative", "group", app.reference("alternative").id);
  app.approveDesign("alternative");
  organize("alternative", "earlier", "Flow");
  organize("last", "remove");
  app.add("new");
  app.core.close();
  const again = start();
  const snapshot = again.handle({ type: "workspace.get" }).designs;
  const { approved } = designFlows(snapshot, diagnostics);
  expect(approved.map(r => r.id)).toEqual(["alternative", "second"]);
  expect(again.freeze("frozen", withArtifacts(...approved.map(r => again.reference(r.id))))).toEqual({ status: "accepted" });
  again.approveDesign("new");
  expect(again.bundle("frozen")).toMatchObject({ bundle: { designs: [{ title: "alternative" }, { title: "second" }] } });
  for (const designId of ["alternative", "second"]) {
    expect(again.handle({ type: "brief.mockup", revisionId: "frozen", designId })).toMatchObject({ html: expect.stringContaining(designId) as unknown });
  }
  expect(again.handle({ type: "brief.mockup", revisionId: "frozen", designId: "new" })).toMatchObject({ status: "rejected" });
  again.core.close();
});

test("Handoff checks shared links against the selected outcome and keeps previous pages frozen", () => {
  const app = start();
  app.add("shared");
  app.approveDesign("shared");
  const shared = app.reference("shared");
  const outcomes = ["invoice", "receipt"].map(id => ({ id, title: id, document: "Goal", mockups: [shared.id], requires: [] }));
  const plan = { branch: "main", outcomes };
  const save = () => app.save({ ...(app.brief() ?? emptyBrief), plan });
  expect(save().status).toBe("accepted");
  const freeze = (id: string, ...pages: ArtifactReference[]) => app.freeze("ready-" + id, {
    ...withArtifacts({ id, label: id, kind: "outcome", revision: null }, ...pages), agentVersion: app.brief()!.agentVersion,
  });
  expect(freeze("invoice").status).toBe("rejected");
  expect(freeze("invoice", shared).status).toBe("accepted");
  outcomes[0]!.mockups = [];
  expect(save().status).toBe("accepted");
  expect(freeze("receipt", shared).status).toBe("accepted");
  for (const id of ["invoice","receipt"]) expect(app.bundle("ready-" + id)).toMatchObject({ status: "loaded", bundle: { design: { id: "shared" } } });
  app.core.close();
});
