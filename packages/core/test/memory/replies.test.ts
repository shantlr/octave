import { expect, test } from "vitest";
import { claim, refsIn, runIdFor, start } from "./support.ts";

const rule = "History belongs below the main navigation";
type App = ReturnType<typeof start>;
const replies = (app: App, discussionId = "sidebar") => app.handle({ type: "memory.replies", discussionId });
const session = (connection: ReturnType<App["submit"]>, id: string) => connection.tell({ type: "session", providerSessionId: id, effective: null });

test("a reply has what was saved from its message, and the next discussion what was sent with it", () => {
  const app = start();
  const { connection } = app.turn(rule, (ref) => [claim(ref, rule, { topic: "History" })]);
  expect(replies(app)).toEqual([{ runId: connection.run.runId, sent: [], saved: [{ id: expect.any(String), topic: "History", text: rule, since: "unchanged" }] }]);
  const told = app.turn("Where does History go?", undefined, { discussionId: "redesign" }).connection;
  expect(replies(app, "redesign")).toMatchObject([{ runId: told.run.runId, sent: [{ text: rule }], saved: [] }]);
  expect(replies(app, "roses")).toEqual([]);
  expect(replies(app, "unknown")).toEqual([]);
  app.core.close();
});

test("only what the agent is known to have read counts, and what it has already does not count again", () => {
  const app = start();
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "History" })]);
  const first = app.submit("Where does History go?", { discussionId: "redesign" });
  session(first, "first");
  expect(replies(app, "redesign")).toEqual([]);
  const before = app.events.length;
  first.say();
  expect(app.events.slice(before).map(({ type }) => type)).toContain("memory.changed");
  expect(replies(app, "redesign")).toHaveLength(1);
  first.complete();
  const second = app.submit("And History on a phone?", { discussionId: "redesign" });
  second.say();
  second.complete();
  expect(second.run.prompt).not.toContain(rule);
  expect(replies(app, "redesign").map(({ runId }) => runId)).toEqual([first.run.runId]);
  app.core.close();
});

test("a later report belongs to the reply of the message that it quotes", () => {
  const app = start();
  const first = app.submit(rule);
  session(first, "first");
  first.say();
  first.complete();
  const second = app.submit("Go on");
  second.report(claim(refsIn(first.run.prompt)[0]!, rule, { topic: "History" }));
  second.say();
  second.complete();
  expect(replies(app).filter(({ saved }) => saved.length > 0).map(({ runId }) => runId)).toEqual([first.run.runId]);
  app.core.close();
});

test("a message to the working agent counts for the reply that read it", () => {
  const app = start();
  const connection = app.submit("Plan the sidebar", { id: "one" });
  connection.say();
  const ref = app.steer(connection, "two", rule);
  connection.settle("two", "steer-read");
  connection.report(claim(ref, rule, { topic: "History" }));
  connection.complete();
  expect(replies(app)).toMatchObject([{ runId: runIdFor("one"), sent: [], saved: [{ text: rule }] }]);
  app.core.close();
});

test("a correction shows, and what was excluded or withdrawn is gone", () => {
  const app = start();
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "History" })]);
  app.turn("Where does History go?", undefined, { discussionId: "redesign" });
  const item = () => app.items("redesign").find(({ topic }) => topic === "History")!;
  const sent = () => replies(app, "redesign").flatMap((reply) => reply.sent.map(({ text, since }) => `${since}: ${text}`));

  expect(app.edit(item(), { action: "correct", text: "History is above" }, "redesign")).toBe("saved");
  expect(sent()).toEqual(["changed: History is above"]);
  expect(app.edit(item(), { action: "undo" }, "redesign")).toBe("saved");
  expect(sent()).toEqual([`unchanged: ${rule}`]);
  expect(app.edit(item(), { action: "exclude" }, "redesign")).toBe("saved");
  expect(sent()).toEqual([]);
  expect(replies(app)).toHaveLength(1);
  expect(app.edit(item(), { action: "include" }, "redesign")).toBe("saved");
  expect(app.edit(item(), { action: "withdraw" }, "redesign")).toBe("saved");
  expect([...replies(app), ...replies(app, "redesign")]).toEqual([]);
  app.core.close();
});

test("something newer takes its place, and a session only hears that the old one ended", () => {
  const app = start();
  const first = app.submit(rule);
  session(first, "first");
  first.report(claim(refsIn(first.run.prompt)[0]!, rule, { topic: "History" }));
  first.say();
  first.complete();
  const next = "Now History goes into the footer";
  const told = app.submit(next, { discussionId: "redesign" });
  const ref = /"ref":"([0-9a-f]{8})"/.exec(told.run.prompt)![1]!;
  told.report(claim(refsIn(told.run.prompt)[0]!, next, { topic: "History", corrects: ref }));
  told.say();
  told.complete();
  expect(replies(app, "redesign")).toMatchObject([{ sent: [{ text: rule, since: "replaced" }], saved: [{ text: next, since: "unchanged" }] }]);

  const later = app.submit("Go on with the sidebar");
  later.say();
  later.complete();
  expect(replies(app).find(({ runId }) => runId === later.run.runId)).toMatchObject({ sent: [{ text: next }], saved: [] });
  app.core.close();
});
