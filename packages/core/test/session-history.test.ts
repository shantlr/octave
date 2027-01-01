import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { historyMigration, historyTools } from "../src/session-history.ts";
import { expect, test } from "vitest";
import { claim, folder, start } from "./memory/support.ts";

test("search and read are scoped, paginated and leave closed history intact", () => {
  const app = start();
  for (let i = 0; i < 10; i++) app.turn("Parcel label " + i);
  const old = app.submit("Which one?");
  const answer = "Parcel " + "🌼".repeat(8000) + " marigold";
  old.say(answer.slice(0, 7));
  old.say(answer.slice(7));
  old.complete();
  app.turn("Private parcel", undefined, { discussionId: "roses" });
  const live = app.submit("Find parcel", { discussionId: "redesign" });
  const [search, read] = live.run.historyTools!;
  const find = (args = {}) => JSON.parse(search!.call({ query: "parcel", ...args }).text).result;
  expect(find().matches).toHaveLength(10);
  expect(find().next).toBe(10);
  expect(find({ offset: 10 })).toMatchObject({ matches: [{ session: "sidebar" }], next: null });
  expect(app.handle({ type: "discussion.close", discussionId: "sidebar" })).toEqual({ status: "accepted" });
  const snapshot = () => [app.handle({ type: "workspace.get" }), app.handle({ type: "history.get", discussionId: "sidebar", before: null })];
  const before = snapshot();
  expect(find({ status: "open" }).matches).toEqual([]);
  const hit = find({ query: "marigold" }).matches[0];
  expect(hit).toMatchObject({ closed: 1, href: "#session-sidebar", excerpt: expect.stringContaining("marigold") });
  const page = (args: object) => JSON.parse(read!.call({ session: hit.session, ...args }).text).result;
  const first = page({ position: hit.position });
  const second = page(first.next);
  expect(first.messages[0].text + second.messages[0].text).toBe(answer);
  expect(second.next).toBeNull();
  expect(page({ session: "current" }).messages).toMatchObject([{ text: "Find parcel" }]);
  for (const session of ["roses", "missing"]) expect(read!.call({ session }).isError).toBe(true);
  expect(search!.call({ query: "*", offset: -1 }).isError).toBe(true);
  expect(snapshot()).toEqual(before);
  live.complete();
  expect(search!.call({ query: "parcel" }).isError).toBe(true);
  app.core.close();
});

test("failed calls keep their input and error across pages, with one final row per id", () => {
  const app = start();
  const turn = app.submit("Check");
  const input = "run " + "x".repeat(8100);
  const event = { type: "activity" as const, tool: "Bash", activityId: "command", title: "run" };
  turn.tell({ ...event, status: "running", input, atMs: 100 });
  turn.tell({ ...event, status: "failed", detail: "missing " + "🌼".repeat(3000), atMs: 200 });
  turn.tell({ ...event, status: "completed", activityId: "ok" });
  turn.tell({ type: "blocked", requestId: "stop", activityId: "stop", title: "Edit" });
  turn.complete();
  const live = app.submit("Investigate", { discussionId: "redesign" });
  const inspect = live.run.historyTools![2]!;
  const page = (cursor = {}) => JSON.parse(inspect.call({ runIds: [turn.run.runId], section: "tools", failedOnly: true, ...cursor }).text).result[0].tools;
  const first = page();
  const second = page(first.next);
  const rows = [...first.items, ...second.items];
  const parts = rows.filter(row => row.id === "command");
  expect(parts.map(row => row.input).join("")).toBe(input);
  expect(parts[0]).toMatchObject({ status: "failed", startedMs: 100, endedMs: 200 });
  expect(parts[1].result).toMatch(/^missing 🌼.*…$/u);
  expect(Buffer.byteLength(parts[1].result)).toBeLessThanOrEqual(8192);
  expect(rows.map(row => row.status)).toEqual(["failed", "failed", "blocked"]);
  expect(second.next).toBeNull();
  live.complete();
  app.core.close();
});

test("only the chosen session's attachments can be opened and image data stays out of text", () => {
  const app = start();
  const id = "00000000-0000-4000-8000-000000000001";
  app.turn('Sample\nAttachment: ".octave/attachments/' + id + '/sample.png"');
  const live = app.submit("Read", { discussionId: "redesign" });
  const read = live.run.historyTools![1]!;
  const view = (session = "sidebar") => read.call({ session, section: "image", attachmentId: id });
  expect(read.call({ session: "sidebar", section: "attachments" }).text).toContain(id);
  expect(view().text).toContain("missing");
  const dir = join(folder, "attachments", id);
  mkdirSync(dir, { recursive: true });
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  writeFileSync(join(dir, "sample.png"), Buffer.from(data, "base64"));
  expect(view("redesign").isError).toBe(true);
  expect(view().image).toEqual({ type: "image", data, mimeType: "image/png" });
  expect(view().text).not.toContain(data);
  expect(view().text).toContain("sample.png");
  live.complete();
  app.core.close();
});

test("migration indexes existing messages and removes deleted text", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE entries(position INTEGER PRIMARY KEY, text TEXT); INSERT INTO entries VALUES (42, 'parcel');");
  db.exec(historyMigration);
  const hits = db.prepare("SELECT rowid FROM session_text WHERE session_text MATCH 'parcel'");
  expect(hits.all()).toEqual([{ rowid: 42 }]);
  db.exec("DELETE FROM entries");
  expect(hits.all()).toEqual([]);
  db.close();
});

test("recent sessions, title hits and run details stay tied to matching runs", () => {
  const app = start();
  const failed = app.submit("Check the queue", { agent: "codex" });
  failed.tell({ type: "activity", activityId: "x", tool: "Read", title: "Read queue", status: "running" });
  failed.tell({ type: "permission", requestId: "p", title: "Open", detail: "Read queue" });
  failed.tell({ type: "failed", code: "billing-unclear", accountProblem: "account-no-status", isUnsent: true });
  const next = app.turn("Try again").connection;
  app.comment(`${next.run.runId}-reply`, "Understood", "Only half of it", "c1");
  const reviewed = app.submit("Look again", { commentIds: ["c1"] });
  reviewed.complete();
  const foreign = app.turn("Try again", undefined, { discussionId: "roses" }).connection;
  const live = app.submit("Investigate", { discussionId: "redesign", agent: "codex" });
  const tools = live.run.historyTools!;
  // The same transport also offers a write to Ideas. History itself stays read-only.
  expect(tools.filter(tool => !tool.readOnly).map(tool => tool.name)).toEqual(["suggest_idea"]);
  const suggest = tools.find(tool => tool.name === "suggest_idea")!;
  expect(suggest.call({ project: "outside" }).isError).toBe(true);
  const call = (name: string, args = {}) => {
    const reply = tools.find(t => t.name === name)!.call(args);
    expect(reply.isError, name + JSON.stringify(args)).toBe(false);
    return JSON.parse(reply.text).result;
  };
  expect(call("search_sessions").matches).toMatchObject([{ session: "sidebar", runId: reviewed.run.runId }]);
  const runId = failed.run.runId;
  expect(call("search_sessions", { query: "private talk", agent: "codex", runStatus: "failed", from: "2000-01-01", sort: "duration" }).matches)
    .toMatchObject([{ runId, failure: "billing-unclear", durationMs: expect.any(Number), href: "#session-sidebar" }]);
  expect(call("search_sessions", { query: "queue", agent: "claude-code" }).matches).toEqual([]);
  expect(call("search_sessions", { until: "2000-01-01" }).matches).toEqual([]);
  expect(call("inspect_run", { runIds: [runId, next.run.runId, foreign.run.runId, "missing"] }))
    .toMatchObject([{ runId }, { status: "completed" }, { unavailable: true }, { unavailable: true }]);
  const detail = (section: string) => call("inspect_run", { runIds: [runId], section })[0][section];
  expect(detail("tools").items).toMatchObject([{ title: "Read queue" }]);
  expect(detail("permissions").items[0]).toMatchObject({ event: "pending" });
  expect(detail("timeline").items.at(-1)).toMatchObject({ kind: "finish" });
  expect(detail("errors")).toMatchObject({ failure: "billing-unclear", cause: "account-no-status" });
  expect(detail("usage")).toEqual({ unavailable: true });
  expect(detail("context").items).toHaveLength(1);
  const section = (section: string) => call("read_session", { session: "sidebar", section }).items;
  expect(section("runs")).toMatchObject([{ runId: reviewed.run.runId, status: "completed" }, { runId: next.run.runId, status: "completed" }, { runId, status: "failed", failure: "billing-unclear" }]);
  expect(section("reviews")).toMatchObject([{ kind: "passage", content: "Only half of it", run_id: reviewed.run.runId }]);
  expect(call("read_session", { session: "sidebar", section: "design", revision: "missing" }).unavailable).toBe(true);
  live.complete();
  app.core.close();
});

test("knowledge dates, sources and replacements are project scoped", () => {
  const app = start();
  const old = "Put labels above the box";
  const updated = "Put labels below the box";
  app.turn(old, ref => [claim(ref, old)]);
  app.turn(updated, ref => [claim(ref, updated, { corrects: old })]);
  app.turn("Put labels inside the box", ref => [claim(ref, "Put labels inside the box")], { discussionId: "roses" });
  const live = app.submit("Check", { discussionId: "redesign" });
  const tool = live.run.historyTools![3]!;
  const search = (args = {}) => JSON.parse(tool.call(args).text).result.matches;
  expect(search({ query: "labels" })).toHaveLength(2);
  expect(search({ topic: "Navigation", status: "superseded", kind: "decision", from: "2000-01-01" }))
    .toMatchObject([{ text: old, replacement: updated, href: "#session-sidebar", recordedMs: expect.any(Number), scope: "project" }]);
  expect(search({ until: "2000-01-01" })).toEqual([]);
  live.complete();
  app.core.close();
});

test("briefs and mockups are listed without a revision, newest first, and only those of that discussion", () => {
  const app = start();
  app.core.close();
  const db = new DatabaseSync(join(folder, "octave.db"));
  const brief = db.prepare("INSERT INTO brief_revisions(id,discussion_id,number,title,markdown,evidence,decisions,artifacts,approved_at) VALUES(?,?,?,'Box',?,'[]','[]','[]','2025-01-01')");
  // More than one page. The names run against the order.
  const numbers = Array.from({ length: 12 }, (_, index) => index + 1);
  for (const number of numbers) brief.run(`brief-${99 - number}`, "sidebar", number, `Brief ${number}`);
  brief.run("other-brief", "redesign", 1, "Other brief");
  db.exec(`
    INSERT INTO design_directions(id,discussion_id,position) VALUES('list','sidebar',1),('grid','sidebar',2),('other','redesign',1);
    INSERT INTO design_revisions(id,direction_id,number,title,html,source_kind,created_at) VALUES
      ('z','list',1,'List','<p>List 1</p>','paste','2025-01-01'),('y','grid',1,'Grid','<p>Grid 1</p>','paste','2025-01-01'),
      ('o','other',1,'Other','<p>Other</p>','paste','2025-01-01'),('x','list',2,'List','<p>List 2</p>','paste','2025-01-01');
  `);
  const [, read] = historyTools(db, "redesign", () => true);
  const all = (section: string) => {
    const contents: string[] = [];
    for (let next: object | null = {}; next;) {
      const page: { items: { content: string }[]; next: object | null } = JSON.parse(read!.call({ session: "sidebar", section, ...next }).text).result;
      contents.push(...page.items.map(({ content }) => content));
      next = page.next;
    }
    return contents;
  };
  expect(all("brief")).toEqual(numbers.map((number) => `Brief ${number}`).reverse());
  expect(all("design")).toEqual(["<p>List 2</p>", "<p>Grid 1</p>", "<p>List 1</p>"]);
  db.close();
});

test("implementation history includes revisions, related discussions and distinguishes missing telemetry", () => {
  const app = start();
  const old = app.turn("Build", undefined, { agent: "codex" }).connection.run.runId;
  const saved = app.turn("Review", undefined, { agent: "codex" }).connection.run.runId;
  const recent = app.turn("Check", undefined, { agent: "codex" }).connection.run.runId;
  app.core.close();
  const db = new DatabaseSync(join(folder, "octave.db"));
  db.prepare("UPDATE runs SET recorded=NULL,activity_count=NULL WHERE id=?").run(old);
  db.prepare("UPDATE runs SET recorded=NULL,activity_count=1 WHERE id=?").run(saved);
  db.prepare("INSERT INTO run_activity(run_id,call_id,title,status,detail) VALUES(?, 'a', 'Review', 'completed', '')").run(saved);
  db.exec(`
    INSERT INTO project_repositories(id,project_id,path,position) VALUES('repo','octave','sample',1);
    INSERT INTO implementations(id,launch_id,request,discussion_id,planning_discussion_id,repository_id,scope,base_ref,agent,created_at,base,status,setup_state)
      VALUES('work','launch','{}','sidebar','redesign','repo','{"markdown":"Build"}','main','{"backendId":"codex"}','2025-01-01','abc','started','none');
    INSERT INTO design_directions(id,discussion_id,position) VALUES('dir','sidebar',1);
    INSERT INTO design_revisions(id,direction_id,number,title,html,source_kind,created_at)
      VALUES('design','dir',1,'Box','<div>Box</div>','paste','2025-01-01');
  `);
  const markdown = "🌼".repeat(8001);
  db.prepare("INSERT INTO brief_revisions(id,discussion_id,number,title,markdown,evidence,decisions,artifacts,approved_at) VALUES('brief','sidebar',1,'Box',?,'[]','[]','[]','2025-01-01')").run(markdown);
  const [search, read, inspect] = historyTools(db, "redesign", () => true);
  expect(JSON.parse(search!.call(undefined).text).result.matches).toHaveLength(1);
  expect(JSON.parse(search!.call({ type: "implementation", agent: "codex" }).text).result.matches)
    .toMatchObject([{ runId: recent, related: [{ session: "redesign" }] }]);
  const section = (section: string, args = {}) => JSON.parse(read!.call({ session: "sidebar", section, ...args }).text).result;
  expect(section("design", { revision: "design" }).items[0].content).toContain("Box");
  const first = section("brief", { revision: "brief" });
  expect(first.items[0].content + section("brief", { revision: "brief", ...first.next }).items[0].content).toBe(markdown);
  expect(section("outcomes").items[0].status).toBe("started");
  expect(section("handoff").items[0]).toMatchObject({ kind: "implementation", content: expect.stringContaining("Build") });
  expect(JSON.parse(inspect!.call({ runIds: [old, recent, saved], section: "tools" }).text).result)
    .toMatchObject([{ tools: { unavailable: true } }, { tools: { items: [] } }, { tools: { items: [{ id: "a", title: "Review", at_ms: null }] } }]);
  db.close();
});
