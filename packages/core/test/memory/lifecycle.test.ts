import { cpSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { migrate, migrations } from "../../src/migrations.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { git } from "../support/repository.ts";
import { commit, createShop, folder, kinds, merge, openCopy, start, stop, until, worked } from "./lifecycle-setup.ts";

test("an approved brief is an intent of its own, a newer one takes its place, and older work keeps what it started from", async () => {
  const octave = start();
  const root = createShop();
  const markdown = octave.approve("brief-1", "Whole prices");
  expect(octave.evidence()).toMatchObject([{ kind: "observation", state: "active", scope: { kind: "project", projectId: "shop" }, text: expect.stringContaining("(Ready 1). This is what was agreed, and says nothing about what is implemented.") }]);
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, { type: "brief", revisionId: "brief-1" });
  octave.approve("brief-2", "Whole prices, and a currency");
  const [older, newer, status] = [octave.evidence().find(({ text }) => text.startsWith("The person") && text.includes("Ready 1"))!, octave.evidence().find(({ text }) => text.includes("Ready 2"))!, octave.status("plan")];
  expect([older.state, newer.state]).toEqual(["superseded", "active"]);
  expect(status.text).toContain("Implementation of the approved brief “About plan” (Ready 1) in the repository shop: an agent has started on it.");

  // Whatever happens to the code, what was agreed stays word for word.
  const agreed = newer.text;
  const tip = commit(work.checkout, { "price.txt": "2\n" });
  work.run.finish();
  await octave.look();
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  git(root, "revert", "--no-edit", tip);
  await octave.look();
  expect(octave.status("plan").text).toContain("reverted later");
  expect(octave.evidence().find(({ text }) => text.includes("Ready 2"))).toMatchObject({ text: agreed, revision: 1 });
  expect(octave.workspace().implementations[0]!.scope).toMatchObject({ revisionId: "brief-1", number: 1, markdown });
});

test("two repositories of one brief have two outcomes, each in its own project", async () => {
  const octave = start();
  const [shop, depot] = [createShop("shop"), createShop("depot")];
  octave.approve("brief-1", "Whole prices");
  const works = [];
  for (const [projectId, root] of [["shop", shop], ["depot", depot]] as const) {
    const work = await octave.launch(root, await octave.add(projectId, root), { type: "brief", revisionId: "brief-1" });
    commit(work.checkout, { "price.txt": "2\n" });
    work.run.finish();
    works.push(work);
  }
  await octave.look();
  git(shop, "merge", "--quiet", "--ff-only", works[0]!.branch);
  await octave.look();
  expect(octave.status("plan", "other").text).toContain("in the repository shop: it is merged into main.");
  expect(octave.status("plan", "depot-talk").text).toContain("in the repository depot: it has commits that main does not have, so Octave knows of no merge.");
  expect(octave.evidence("roses")).toEqual([]);

  // One that is gone says nothing about the work, and does not hold up the other one.
  renameSync(depot, `${depot}-moved`);
  git(shop, "revert", "--no-edit", "HEAD");
  await octave.look();
  expect(octave.status("plan", "other").text).toContain("reverted later");
  expect(octave.status("plan", "depot-talk").text).toContain("so Octave knows of no merge.");
  expect(octave.records).toContain("lifecycle.look-failed:");
});

test("only the person drops work, and writing to it takes it up again", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, "Whole prices");
  const drop = (isDropped: boolean) => octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped });
  expect(drop(true)).toEqual({ status: "rejected", reason: "run-active" });
  work.run.finish();
  octave.handle({ type: "discussion.close", discussionId: work.discussionId });
  expect(octave.status("Whole").state).toBe("active");
  octave.handle({ type: "discussion.reopen", discussionId: work.discussionId });

  const commits = git(root, "for-each-ref");
  expect([drop(true), drop(true)]).toEqual([{ status: "accepted" }, { status: "accepted" }]);
  expect(octave.status("Whole")).toMatchObject({ state: "abandoned", text: expect.stringContaining("The person dropped this work.") });
  expect(octave.workspace().implementations[0]!.isDropped).toBe(true);
  expect(git(root, "for-each-ref")).toBe(commits);
  await until(() => expect(octave.handle({ type: "message.submit", discussionId: work.discussionId, submissionId: "again", text: "One more try", selection: sampleSelection })).toMatchObject({ status: "accepted" }));
  expect(octave.workspace().implementations[0]!.isDropped).toBe(false);
  expect(octave.events.findLast(({ type }) => type === "implementation.changed")).toMatchObject({ implementation: { isDropped: false } });
  expect(kinds(work.id)).toEqual(["launched", "started", "dropped", "resumed"]);
  expect(octave.handle({ type: "implementation.drop", implementationId: "nothing", isDropped: true })).toEqual({ status: "rejected", reason: "unknown-implementation" });
});

test("dropped work that is merged is still in the code", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped: true });
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  expect(octave.status("Whole")).toMatchObject({ state: "active", text: expect.stringMatching(/it is merged into main.*dropped the rest/) });
});

test("a review is what the person did: comments that were sent, and all files marked", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const files = async () => {
    const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId });
    if (!("changes" in result) || typeof result.changes !== "object") throw new Error("No changes");
    return result.changes;
  };
  const { files: changed, head } = await files();
  const [file] = changed;
  octave.handle({ type: "review.mark-viewed", discussionId, repositoryId, path: file!.path, version: file!.version, isViewed: true });
  await until(() => expect(octave.status("Whole").text).toContain("marked all of its changed files as viewed, which is no approval."));

  const comment = { id: "note", discussionId, repositoryId, repositoryName: "shop", path: "price.txt", side: "current" as const, start: 1, end: 1, excerpt: "2", revision: { head, version: file!.version }, text: "Why two?", isAdded: true };
  expect(octave.handle({ type: "code-comment.save", comment })).toEqual({ status: "accepted" });
  // Written is not sent.
  expect(kinds(work.id)).not.toContain("commented");
  octave.handle({ type: "message.submit", discussionId, submissionId: "comments", text: "Why two?", selection: sampleSelection, draft: { text: "", commentIds: ["note"] } });
  expect(octave.status("Whole").text).toContain("The person sent comments on its code.");
  await until(() => expect(octave.agent.runs).toHaveLength(2));
  commit(work.checkout, { "price.txt": "3\n" });
  octave.agent.runs.at(-1)!.finish();
  await octave.look();
  expect(octave.status("Whole").text).toContain("The person sent comments on its code, before its latest commits.");
  expect(octave.status("Whole").text).toContain("Octave knows of no merge");
});

test("agents hear of it in other discussions, cannot change it, and hear when it changes", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  expect(octave.evidence(work.discussionId)).toEqual([]);
  expect(work.run.run.prompt).not.toContain("Octave last saw");

  const ask = (submissionId: string) => {
    expect(octave.handle({ type: "message.submit", discussionId: "other", submissionId, text: "What about whole prices?", selection: sampleSelection })).toMatchObject({ status: "accepted" });
    return octave.agent.runs.at(-1)!;
  };
  const first = ask("one");
  expect(first.run.prompt).toMatch(/History of the work[^\n]*\n.*Octave knows of no merge/);
  const [, message] = /has the reference (m-[0-9a-f]+)/.exec(first.run.prompt)!;
  const status = octave.status("Whole");
  first.run.tool!.call({ items: [{ message, quote: "What about whole prices?", kind: "observation", status: "settled", topic: "Whole prices", statement: "Whole prices are merged", corrects: status.id }] });
  first.say("Merged.");
  first.finish();
  expect(octave.status("Whole")).toMatchObject({ revision: status.revision, state: "active" });

  const { version } = octave.core.knowledge.read("other", null);
  for (const edit of [{ action: "correct", text: "It is merged" }, { action: "withdraw" }, { action: "undo" }] as const) expect(octave.core.knowledge.edit("other", version, status, edit)).toBe("denied");

  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  const second = ask("two");
  expect(second.run.prompt).toMatch(/Changed\. Each takes the place.*\n.*it is merged into main/);
  second.say("Yes.");
  second.finish();
  expect(octave.core.knowledge.edit("other", octave.core.knowledge.read("other", null).version, octave.status("Whole"), { action: "exclude" })).toBe("saved");
  expect(ask("three").run.prompt).not.toContain("it is merged");
});

test("commits that were merged before a look saw them make a review outdated", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId });
  if (!("changes" in result) || typeof result.changes !== "object") throw new Error("No changes");
  const [file] = result.changes.files;
  octave.handle({ type: "review.mark-viewed", discussionId, repositoryId, path: file!.path, version: file!.version, isViewed: true });
  await until(() => expect(octave.status("Whole").text).toContain("marked all of its changed files as viewed"));
  commit(work.checkout, { "more.txt": "more\n" });
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toMatch(/it is merged into main\..*which is no approval, before its latest commits\./);
});

test("comments in the middle of a run count beside those that started it", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const write = (id: string, head: string) => {
    const comment = { id, discussionId, repositoryId, repositoryName: "shop", path: "price.txt", side: "current" as const, start: 1, end: 1, excerpt: "2", revision: { head, version: "1" }, text: "Why?", isAdded: true };
    expect(octave.handle({ type: "code-comment.save", comment })).toEqual({ status: "accepted" });
  };
  write("first", work.tip);
  octave.handle({ type: "message.submit", discussionId, submissionId: "comments", text: "Why?", selection: sampleSelection, draft: { text: "", commentIds: ["first"] } });
  await until(() => expect(octave.agent.runs).toHaveLength(2));
  write("second", commit(work.checkout, { "price.txt": "3\n" }));
  const runId = octave.workspace().runs.findLast((run) => run.discussionId === discussionId)!.id;
  expect(octave.handle({ type: "message.steer", discussionId, runId, submissionId: "steer", text: "And this?", draft: { text: "", commentIds: ["second"] } })).toMatchObject({ status: "accepted" });
  octave.agent.runs.at(-1)!.read("steer");
  octave.agent.runs.at(-1)!.finish();
  await octave.look();
  expect(kinds(work.id).filter((kind) => kind === "commented")).toHaveLength(2);
  expect(octave.status("Whole").text).toContain("The person sent comments on its code.");
});

test("a profile from before gets its approvals and launches, and its knowledge stays as it was", async () => {
  const octave = start();
  const root = createShop();
  octave.approve("brief-1", "Whole prices");
  const work = await octave.launch(root, await octave.add("shop", root), { type: "brief", revisionId: "brief-1" });
  work.run.finish();
  octave.handle({ type: "decision.save", decision: { id: "rule", discussionId: "other", sourceEntryId: null, text: "Prices are whole", rationale: "", status: "active" } });
  await octave.look();
  await stop(octave.core);

  // The same data in the tables of the version before.
  const lifecycle = migrations.findIndex((sql) => sql.includes("memory_lifecycle_events"));
  const path = join(folder, "octave.db");
  cpSync(path, `${path}.new`);
  rmSync(path);
  for (const end of ["-wal", "-shm"]) rmSync(path + end, { force: true });
  const old = new DatabaseSync(path);
  migrate(old, migrations.slice(0, lifecycle));
  old.exec("PRAGMA foreign_keys = OFF");
  old.exec(`ATTACH '${path}.new' AS new; DELETE FROM memory_clock`);
  const tables = old.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'memory_index%'").all().map(({ name }) => name as string);
  const evidence = "SELECT item_id FROM new.memory_lifecycle_items";
  for (const table of tables) {
    // Copy only the columns the older schema knows, even when a later migration extended the table.
    const columns = old.prepare(`PRAGMA main.table_info(${table})`).all().map(({ name }) => `"${name}"`).join(", ");
    old.exec(`INSERT INTO main.${table} SELECT ${columns} FROM new.${table}${table === "memory_items" ? ` WHERE id NOT IN (${evidence})` : ["memory_revisions", "memory_sources", "memory_item_projects"].includes(table) ? ` WHERE item_id NOT IN (${evidence})` : ""}`);
  }
  const revisions = old.prepare("SELECT * FROM memory_revisions ORDER BY rowid").all();
  expect(revisions).toHaveLength(1);
  old.close();

  const again = start();
  expect(again.evidence().map(({ text }) => text.slice(0, 20)).sort()).toEqual(["Implementation of the", "The person approved "].map((text) => text.slice(0, 20)).sort());
  expect(kinds(work.id).slice(0, 2)).toEqual(["launched", "started"]);
  const now = openCopy();
  expect(now.prepare("SELECT * FROM memory_revisions WHERE cause <> 'observed' ORDER BY rowid").all()).toEqual(revisions);
  now.close();
});
