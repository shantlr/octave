import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CoreCommand, DesignPlace, DesignsCommand, PhoneSize, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrations } from "../src/migrations.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-designs-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics, checkout } = fixtureIds;

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  type Add = Extract<DesignsCommand, { type: "design.add" }>;
  return {
    core,
    agent,
    events,
    handle,
    designs: () => handle({ type: "workspace.get" }).designs,
    add: (revisionId: string, place: DesignPlace, { html = `<p>${revisionId}</p>`, discussionId = diagnostics, source = { kind: "paste" } }: Partial<Add> = {}) => handle({ type: "design.add", revisionId, discussionId, title: revisionId, html, source, place }),
    submit: (submissionId: string, text = "Hello") => handle({ type: "message.submit", discussionId: diagnostics, submissionId, text, selection: sampleSelection }),
    finish: (submissionId: string) => {
      for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(submissionId));
    },
  };
}

test("revisions stay behind their direction, and a branch keeps the exact one it came from", () => {
  const octave = start();
  octave.add("one", { type: "separate" });
  octave.add("two", { type: "iterate", baseId: "one" });
  // Going on from an older one still makes the newest of the direction.
  octave.add("three", { type: "iterate", baseId: "one" });
  expect(octave.handle({ type: "design.branch", revisionId: "copy", fromId: "two" })).toEqual({ status: "accepted", revisionId: "copy" });
  octave.add("after", { type: "iterate", baseId: "copy" });
  octave.add("other", { type: "branch", baseId: "three" });

  const { directions, revisions } = octave.designs();
  expect(directions.map(({ position }) => position)).toEqual([0, 1, 2]);
  expect(revisions.map(({ id, number, parentId }) => [id, octave.core.designOf(id)!.label, number, parentId])).toEqual([
    ["one", "A1", 1, null],
    ["two", "A2", 2, "one"],
    ["three", "A3", 3, "one"],
    ["copy", "B1", 1, "two"],
    ["after", "B2", 2, "copy"],
    ["other", "C1", 1, "three"],
  ]);
  expect(octave.core.designOf("copy")).toMatchObject({ html: "<p>two</p>", source: { kind: "branch" } });
  expect(octave.core.designOf("one")!.html).toBe("<p>one</p>");
});

test("a repeated command changes nothing, and another design cannot take an ID", () => {
  const octave = start();
  octave.add("one", { type: "separate" });
  octave.handle({ type: "design.branch", revisionId: "copy", fromId: "one" });
  const before = octave.events.length;
  expect(octave.add("one", { type: "separate" })).toEqual({ status: "accepted", revisionId: "one" });
  expect(octave.handle({ type: "design.branch", revisionId: "copy", fromId: "one" })).toEqual({ status: "accepted", revisionId: "copy" });
  expect(octave.events).toHaveLength(before);
  expect(octave.add("one", { type: "separate" }, { html: "<p>changed</p>" })).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(octave.handle({ type: "design.branch", revisionId: "one", fromId: "copy" })).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(octave.core.designOf("one")!.html).toBe("<p>one</p>");
});

test("designs belong to one discussion", () => {
  const octave = start();
  octave.add("one", { type: "separate" });
  expect(octave.add("x", { type: "iterate", baseId: "one" }, { discussionId: checkout })).toEqual({ status: "rejected", reason: "unknown-base" });
  expect(octave.add("x", { type: "branch", baseId: "missing" })).toEqual({ status: "rejected", reason: "unknown-base" });
  expect(octave.add("x", { type: "separate" }, { discussionId: "missing" })).toEqual({ status: "rejected", reason: "unknown-discussion" });
  octave.add("theirs", { type: "separate" }, { discussionId: checkout });
  expect(octave.core.designOf("theirs")!.label).toBe("A1");
  octave.handle({ type: "design.approve", approvalId: "a", revisionId: "theirs" });
  expect(octave.core.designOf("one")!.isApproved).toBe(false);
});

test("HTML in a reply adds no design, and designs that came from replies before stay as they are", () => {
  const first = start();
  first.submit("s", "Show an example in a ```html block");
  first.finish("s");
  const reply = first.handle({ type: "workspace.get" }).entries.findLast(({ role, discussionId }) => role === "agent" && discussionId === diagnostics)!;
  expect(reply.text).toContain("```html\n<!doctype html>");
  expect(first.designs().revisions).toEqual([]);
  first.core.close();

  // Written by an earlier version of Octave.
  const old = new Store(join(folder, "octave.db"));
  old.designs.addDirection({ id: "a", discussionId: diagnostics, position: 0 });
  const saved = { id: "old", directionId: "a", discussionId: diagnostics, number: 1, parentId: null, title: "Untitled design", source: { kind: "reply", entryId: reply.id, block: 0 }, createdAt: "2026-12-01T00:00:00.000Z" } as const;
  old.designs.add(saved, "<p>old</p>");
  old.close();

  const again = start();
  expect(again.designs().revisions).toEqual([saved]);
  expect(again.handle({ type: "design.get", revisionId: "old" })).toMatchObject({ status: "loaded", design: { label: "A1", html: "<p>old</p>" } });
  expect(again.handle({ type: "design.approve", approvalId: "a", revisionId: "old" })).toEqual({ status: "accepted" });
  expect(again.handle({ type: "design.branch", revisionId: "copy", fromId: "old" })).toEqual({ status: "accepted", revisionId: "copy" });
  again.core.close();
});

test("an approval names one revision for good, and the newest approval counts", () => {
  const first = start();
  first.add("one", { type: "separate" });
  first.add("two", { type: "iterate", baseId: "one" });
  expect(first.handle({ type: "design.approve", approvalId: "a", revisionId: "one" })).toEqual({ status: "accepted" });
  // A second click has an ID of its own, but there is nothing new to record.
  first.handle({ type: "design.approve", approvalId: "b", revisionId: "one" });
  expect(first.handle({ type: "design.approve", approvalId: "a", revisionId: "two" })).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(first.handle({ type: "design.approve", approvalId: "c", revisionId: "missing" })).toEqual({ status: "rejected", reason: "unknown-revision" });
  first.submit("s");
  first.add("three", { type: "iterate", baseId: "two" });
  expect(first.core.designOf("one")!.isApproved).toBe(true);
  first.handle({ type: "design.approve", approvalId: "d", revisionId: "three" });
  first.handle({ type: "studio.resize", width: 700 });
  first.handle({ type: "question-pane.resize", side: "width", size: 400 });
  first.handle({ type: "question-pane.resize", side: "width", size: 460 });
  const before = first.designs();
  first.core.close();

  const again = start();
  expect(again.designs()).toEqual(before);
  expect(before.approvals).toMatchObject([
    { id: "a", revisionId: "one", afterRunId: null },
    { id: "d", revisionId: "three", afterRunId: runIdFor("s") },
  ]);
  expect(before.paneWidth).toBe(700);
  // The height was never chosen, so the window decides about it.
  expect(before.questionPane).toEqual({ width: 460 });
  expect(again.handle({ type: "design.get", revisionId: "one" })).toMatchObject({ status: "loaded", design: { id: "one", label: "A1", html: "<p>one</p>", isApproved: false } });
  expect(again.handle({ type: "design.get", revisionId: "missing" })).toEqual({ status: "rejected", reason: "unknown-revision" });
});

test("named phone sizes stay for all projects until they are removed", () => {
  const first = start();
  const sizes = [["small", "Small phone", 320, 568], ["fold", "Fold, open", 673, 841]].map(([id, name, width, height]) => ({ id, name, width, height }) as PhoneSize);
  const [small, fold] = sizes as [PhoneSize, PhoneSize];
  for (const size of sizes) expect(first.handle({ type: "phone-size.save", size })).toEqual({ status: "accepted" });
  // The answer got lost, and the window says it again.
  first.handle({ type: "phone-size.save", size: fold });
  expect(first.events.at(-1)).toMatchObject({ type: "phone-sizes.changed", sizes: [fold, small] });
  expect(first.handle({ type: "phone-size.save", size: { ...small, id: "other", name: "small PHONE" } })).toEqual({ status: "rejected", reason: "name-taken" });
  first.core.close();

  const again = start();
  expect(again.handle({ type: "workspace.get" }).phoneSizes).toEqual([fold, small]);
  expect(again.handle({ type: "phone-size.remove", sizeId: "fold" })).toEqual({ status: "accepted" });
  expect(again.handle({ type: "workspace.get" }).phoneSizes).toEqual([small]);
  again.core.close();
});

test("a snapshot has no markup, because it would be sent with every start of a window", () => {
  const octave = start();
  octave.add("one", { type: "separate" }, { html: "<p>secret</p>" });
  expect(JSON.stringify([octave.designs(), octave.events])).not.toContain("secret");
});

test("a profile from before the Studio keeps its data", () => {
  const path = join(folder, "octave.db");
  const old = new Store(path, migrations.slice(0, 9));
  old.addProject({ id: "p", name: "Garden", color: "#000000", agentOverride: null });
  old.close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ projects: [{ id: "p" }], designs: { directions: [], revisions: [], approvals: [], paneWidth: 620 } });
  store.close();
  const database = new DatabaseSync(path);
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  database.close();
});
