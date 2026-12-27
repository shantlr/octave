import { DatabaseSync } from "node:sqlite";
import { historyMigration } from "../src/session-history.ts";
import { expect, test } from "vitest";
import { start } from "./memory/support.ts";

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
  for (const session of ["roses", "redesign", "missing"]) expect(read!.call({ session }).isError).toBe(true);
  expect(search!.call({ query: "*", offset: -1 }).isError).toBe(true);
  expect(snapshot()).toEqual(before);
  live.complete();
  expect(search!.call({ query: "parcel" }).isError).toBe(true);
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
