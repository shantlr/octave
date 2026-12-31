import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "../../agent-acp/test/support.ts";
import { Journal, type Job } from "../src/journal.ts";

let folder: string;
let journal: Journal;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-journal-"));
  journal = new Journal(join(folder, "run.db"), { run: run(), settings: {} as Job["settings"] });
});
afterEach(() => {
  journal.db.close();
  rmSync(folder, { recursive: true, force: true });
});

const commands = () => journal.read("commands", 0).map(({ body }) => body);
const messages = () => journal.outputs().flatMap((output) => (output.type === "message" ? [output.message] : []));

test("a message is taken once, however often it arrives", () => {
  journal.steer("a", "Use tabs");
  journal.steer("a", "Use tabs");
  journal.giveBack("a");
  journal.steer("b", "And this");
  expect(commands()).toEqual([{ type: "steer", id: "a", text: "Use tabs" }, { type: "steer", id: "b", text: "And this" }]);
});

test("a message that was read already is not taken again", () => {
  journal.tell({ type: "steer-read", submissionId: "a", startsRun: false });
  journal.steer("a", "Use tabs");
  expect(commands()).toEqual([]);
});

test("a message that comes after the end comes back at once", () => {
  journal.tell({ type: "text", text: "Done." });
  journal.db.exec("UPDATE state SET done=1");
  journal.steer("late", "One more thing");
  journal.steer("late", "One more thing");
  expect(messages()).toEqual([{ type: "text", text: "Done.", sequence: 1 }, { type: "steer-returned", submissionId: "late", sequence: 2 }]);
});

test("a message that never left Octave comes back with the file that kept it", () => {
  const undelivered = { name: "screen.png", reason: "missing" as const };
  journal.giveBack("a", undelivered);
  journal.interrupt();
  expect(messages()[0]).toMatchObject({ type: "steer-returned", submissionId: "a", undelivered });
});

test("a run that nobody goes on with says of each message what is known", () => {
  journal.steer("read", "One");
  journal.steer("taken", "Two");
  journal.steer("waiting", "Three");
  journal.tell({ type: "steer-read", submissionId: "read", startsRun: false });
  journal.tell({ type: "permission", requestId: "blue", title: "Blue?", detail: "Blue?" });
  journal.setRecovery({ taken: 2 });
  journal.interrupt();
  journal.interrupt();
  expect(messages().slice(2)).toEqual([
    { type: "request-expired", requestId: "blue", sequence: 3 },
    { type: "steer-uncertain", submissionId: "taken", sequence: 4 },
    { type: "steer-returned", submissionId: "waiting", sequence: 5 },
    { type: "disconnected" },
  ]);
  expect(journal.state().done).toBe(1);
});

test("an answer counts once", () => {
  journal.answer("blue", "deny");
  journal.answer("blue", "allow");
  expect(commands()).toEqual([{ type: "answer", id: "blue", decision: "deny" }]);
});
