import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { designPageIntro, designRequest, emptyBrief, renderMessage, withSelectedDesign, type PassageComment } from "@octave/contracts";
import { expect, test, vi } from "vitest";
import { MemoryStore } from "../../src/memory/capture/store.ts";
import { claim, crash, folder, refsIn, runIdFor, start } from "./support.ts";

const history = "History belongs below the main navigation";

test("an agent reports during its turn, and another discussion knows it without another request", () => {
  const first = start();
  const { connection, reply } = first.turn(`${history}, please.`, (ref) => [claim(ref, history)]);
  expect(reply).toMatchObject({ isError: false });
  expect(first.connections).toHaveLength(1);
  expect(first.isolated).toHaveLength(0);
  expect(first.events.at(-1)).toMatchObject({ type: "run.changed" });
  expect(first.events.filter(({ type }) => type === "memory.changed")).toHaveLength(1);
  // The discussion shows neither the reference nor the tool.
  const { entries } = first.handle({ type: "workspace.get" });
  expect(entries.map(({ text }) => text)).toEqual([`${history}, please.`, "Understood."]);
  expect(connection.run.prompt).toContain("octave-reference");
  first.handle({ type: "discussion.close", discussionId: "sidebar" });
  first.core.close();

  const second = start();
  expect(second.states("redesign")).toEqual([`active: ${history}`]);
  second.handle({ type: "discussion.reopen", discussionId: "sidebar" });
  expect(second.items()).toHaveLength(1);
  expect(second.connections).toHaveLength(0);
  second.core.close();
});

test("without the switch a prompt is as it was, and only what was sent is on record", () => {
  const app = start({ memory: { defaults: { isCapturing: false } } });
  const connection = app.submit(history);
  expect(connection.run.prompt).toBe(history);
  expect(connection.run.tool).toBeUndefined();
  connection.complete();
  expect(app.core.memoryStatus("sidebar")).toMatchObject({ isCapturing: false, gaps: [], tool: { connections: 0 } });
  app.core.close();
});

test("a remark on a passage is its own source, and a short yes stays with that passage", () => {
  const app = start();
  const first = app.submit("How could the sidebar look?");
  first.say("Use a stable order. Sort by activity instead.");
  first.complete();
  const entryId = `${first.run.runId}-reply`;
  const comments = [app.comment(entryId, "Use a stable order.", "Yes", "c1"), app.comment(entryId, "Sort by activity instead.", "Not now", "c2")];
  const text = renderMessage("Remember the archive", comments);
  const second = app.submit(text, { commentIds: ["c1", "c2"], draft: "Remember the archive" });
  const refs = refsIn(second.run.prompt);
  expect(refs).toHaveLength(3);
  second.report(
    claim(refs[0]!, "Yes", { statement: "The sidebar keeps a stable order", topic: "Order" }),
    claim(refs[1]!, "Not now", { statement: "Sorting by activity comes later", kind: "proposal", status: "deferred", topic: "Activity" }),
    claim(refs[2]!, "Remember the archive", { kind: "observation", topic: "Archive" }),
  );
  second.complete();
  expect(app.states()).toEqual(["active: Remember the archive", "active: The sidebar keeps a stable order", "deferred: Sorting by activity comes later"]);
  const yes = app.items().find(({ text }) => text.includes("stable"))!;
  expect(app.core.knowledge.source("sidebar", yes)).toEqual({ excerpt: "On “Use a stable order.”:\nYes", entryId: `${second.run.runId}-request` });
  app.core.close();
});

test("several answers to open questions are sources of their own", () => {
  const app = start();
  const discussionId = "sidebar";
  app.handle({ type: "brief.save", discussionId, brief: { ...emptyBrief, openQuestions: "Which order?\nWhich width?" } });
  const comments = [["Which order?", "By name", "q1"], ["Which width?", "Narrow", "q2"]].map(([quote, text, id]): PassageComment => ({ id: id!, discussionId, entryId: null, isQuestion: true, start: 0, end: quote!.length, quote: quote!, place: 1, places: 1, text: text! }));
  for (const comment of comments) app.handle({ type: "comment.save", comment });
  const run = app.submit(renderMessage("Keep the footer", comments), { commentIds: ["q1", "q2"], draft: "Keep the footer" });
  expect(refsIn(run.run.prompt)).toHaveLength(3);
  app.core.close();
});

test("words of the agent, a bare go and a passage are no evidence", () => {
  const app = start();
  const first = app.submit("Any idea?");
  first.say("Drop History and use one global search for everything.");
  first.complete();
  const { reply } = app.turn("Go", (ref) => [claim(ref, "Go", { statement: "Drop History" })]);
  expect(reply).toMatchObject({ isError: false });
  app.turn("Drop History and use one global search for everything.", (ref) => [claim(ref, "use one global search for everything")]);
  const quoting = app.turn("> Drop History\n\nI do not know yet.", (ref) => [claim(ref, "Drop History")]);
  expect(quoting.reply).toMatchObject({ isError: true });
  expect(app.outcomes()).toEqual(["bare-assent", "agent-words"]);
  expect(app.items()).toEqual([]);
  app.core.close();
});

test("a report waits until its prompt is known to be read, and a stopped one never counts", () => {
  const app = start();
  const first = app.submit(history);
  first.report(claim(refsIn(first.run.prompt)[0]!, history));
  expect(app.items()).toEqual([]);
  first.say();
  expect(app.items()).toHaveLength(1);
  first.complete();

  const rule = "Archived chats stay searchable forever";
  const second = app.submit(rule);
  second.report(claim(refsIn(second.run.prompt)[0]!, rule));
  second.tell({ type: "failed", code: "start-timeout" });
  expect(app.items()).toHaveLength(1);
  expect(app.outcomes()).toEqual(["saved", "delivery-unconfirmed"]);
  // Its connection is over, whoever calls.
  expect(second.report(claim(refsIn(second.run.prompt)[0]!, rule))).toMatchObject({ isError: true });
  app.core.close();
});

test("the same report counts once, and a crash keeps one that still waits", () => {
  const app = start();
  const connection = app.submit(`${history}. Old chats stay searchable.`);
  const item = claim(refsIn(connection.run.prompt)[0]!, history);
  connection.report(item);
  connection.report(item);
  connection.say();
  connection.report(item);
  connection.report({ ...item, statement: "History is below the navigation" });
  expect(app.outcomes()).toEqual(["saved", "duplicate"]);
  app.steer(connection, "late", "One more thing about archives");
  connection.report(claim(refsIn(connection.run.prompt)[0]!, "Old chats stay searchable", { topic: "Search" }));
  expect(app.outcomes()).toHaveLength(2);
  const restore = crash();
  app.core.close();
  restore();
  // Nobody can say any more whether the last message was read, or what it would have changed.
  const again = start();
  expect(again.states()).toEqual([`active: ${history}`]);
  expect(again.outcomes()).toEqual(["stale"]);
  expect(again.core.memoryStatus("sidebar").gaps).toEqual([{ state: "open", reason: "rejected", count: 1 }]);
  again.core.close();
});

test("a malformed or forged report saves nothing from outside of its discussion", () => {
  const app = start();
  const other = app.submit("Roses need water every day", { discussionId: "roses" });
  const connection = app.submit(history);
  const [ref] = refsIn(connection.run.prompt);
  connection.say();
  other.say();
  expect(connection.run.tool!.call("nonsense")).toMatchObject({ isError: true });
  expect(connection.run.tool!.call({ items: [], discussionId: "roses" })).toMatchObject({ isError: true });
  expect(connection.report({ ...claim(ref!, history), projectId: "garden" })).toMatchObject({ isError: true });
  const forged = connection.report(claim(refsIn(other.run.prompt)[0]!, "Roses need water every day"));
  expect(forged.text).not.toContain("Roses");
  expect(connection.report(claim(runIdFor("s1-roses"), "Roses need water every day"))).toMatchObject({ isError: true });
  expect(app.items()).toEqual([]);
  expect(app.items("roses")).toEqual([]);
  connection.complete();
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([{ state: "open", reason: "rejected", count: 1 }]);
  app.core.close();
});

test("steering: a read message counts, an uncertain and a returned one never do, and an undo holds against a replay", () => {
  const app = start();
  const connection = app.submit("Let us plan the sidebar");
  connection.say();
  const lost = app.steer(connection, "lost", "Remove the search field completely");
  connection.settle("lost", "steer-uncertain");
  // Until the person decides about it, later messages stay in Octave.
  app.core.handle({ type: "steer.resolve", steerId: "lost", choice: "discard" });
  const back = app.steer(connection, "back", "Colour every project icon red");
  connection.settle("back", "steer-returned");
  const read = app.steer(connection, "read", "Keep the project order stable");
  const items = [claim(lost, "Remove the search field completely"), claim(back, "Colour every project icon red"), claim(read, "Keep the project order stable")];
  for (const item of items) connection.report(item);
  // Until the last one has a verdict, everything waits.
  expect(app.items()).toEqual([]);
  connection.settle("read", "steer-read");
  expect(app.states()).toEqual(["active: Keep the project order stable"]);
  expect(app.edit(app.items()[0]!, { action: "undo" })).toBe("saved");
  for (const item of items) connection.report({ ...item, statement: `Again: ${item.statement}` });
  connection.complete();
  // Only its own discussion hears that it was taken back, because the agent there can have read the words.
  expect(app.states("sidebar", "order search icon")).toEqual(["withdrawn: Keep the project order stable"]);
  expect(app.states("redesign", "order search icon")).toEqual([]);
  expect(app.outcomes().filter((outcome) => outcome === "saved")).toHaveLength(1);
  app.core.close();
});

test("a message that is read after the end becomes a run of its own, and its report belongs there", () => {
  const app = start();
  const connection = app.submit("Let us plan the sidebar");
  connection.say();
  const ref = app.steer(connection, "next", history);
  connection.complete();
  connection.settle("next", "steer-read", true);
  connection.report(claim(ref, history));
  connection.say();
  connection.complete();
  expect(app.states()).toEqual([`active: ${history}`]);
  expect(app.core.knowledge.source("sidebar", app.items()[0]!)).toMatchObject({ entryId: `${runIdFor("next")}-request` });
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([]);
  app.core.close();
});

test("History: a doubt gives way to the correction, and no old reading returns", () => {
  const app = start();
  const doubt = "I am not sure we need History in the sidebar";
  const { connection } = app.turn(doubt, (ref) => [claim(ref, doubt, { kind: "proposal", status: "tentative", statement: "History may not be needed in the sidebar", topic: "History" })]);
  const later = "Keep History accessible, but less prominent";
  app.turn(later, (ref) => [claim(ref, later, { topic: "History", corrects: "History may not be needed in the sidebar" })]);
  expect(app.outcomes()).toEqual(["saved", "replaced"]);
  expect(app.states("redesign", "history")).toEqual([`active: ${later}`, "superseded: History may not be needed in the sidebar"]);

  // The same old message, read again and understood worse.
  const [old] = refsIn(connection.run.prompt);
  app.turn("Anything else?", () => [claim(old!, doubt, { statement: "Drop History", topic: "History" })]);
  const active = app.items("sidebar", "history").find(({ state }) => state === "active")!;
  app.edit(active, { action: "undo" });
  app.turn("And now?", () => [claim(old!, doubt, { statement: "Drop History for good", topic: "History", kind: "observation" })]);
  expect(app.outcomes().slice(2)).toEqual(["withdrawn", "withdrawn"]);
  expect(app.items("redesign").filter(({ state }) => state === "active")).toEqual([]);
  app.core.close();
});

test("a correction finds what it means in other words, and asks when there is a choice", () => {
  const app = start();
  const csv = "Reports are exported as CSV files";
  const bills = "Invoices are exported as CSV files";
  app.turn(`${csv}. ${bills}.`, (ref) => [claim(ref, csv, { topic: "Reports" }), claim(ref, bills, { topic: "Invoices" })]);
  const first = "Invoices should be PDF after all";
  app.turn(first, (ref) => [claim(ref, first, { topic: "Invoices", corrects: "Exporting invoices as CSV" })]);
  expect(app.states()).toEqual([`active: ${first}`, `active: ${csv}`, `superseded: ${bills}`].sort());

  const plain = "Files should be JSON now";
  const connection = app.submit(plain);
  const [ref] = refsIn(connection.run.prompt);
  const item = claim(ref!, plain, { topic: "Files", corrects: "the old format" });
  connection.say();
  const reply = connection.report(item);
  expect(reply.isError).toBe(true);
  const id = app.items().find(({ text }) => text === csv)!.id;
  expect(reply.text).toContain(id);
  expect(app.items().some(({ text }) => text === plain)).toBe(false);
  expect(connection.report({ ...item, corrects: id })).toMatchObject({ isError: false });
  connection.complete();
  expect(app.outcomes().slice(-2)).toEqual(["unknown-target", "replaced"]);
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([]);
  app.core.close();
});

test("a correction leaves another subject alone that only mentions the same thing", () => {
  const app = start();
  const doubt = "Not sure about tags, since archived items leave the main sidebar";
  app.turn(doubt, (ref) => [claim(ref, doubt, { kind: "problem", status: "tentative", topic: "Tags" })]);
  const words = "The archive goes back into the main sidebar";
  app.turn(words, (ref) => [claim(ref, words, { topic: "Archive", corrects: "Archived items leave the main sidebar" })]);
  expect(app.states()).toEqual([`tentative: ${doubt}`]);
  expect(app.outcomes()).toEqual(["saved", "unknown-target"]);
  app.core.close();
});

test("an agent is not told about something that was left out of its discussion", () => {
  const app = start();
  const rule = "Secret files are kept for a year";
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "Files" })]);
  app.edit(app.items()[0]!, { action: "exclude" });
  const { reply } = app.turn("Files should be JSON now", (ref) => [claim(ref, "Files should be JSON now", { topic: "Files", corrects: "the old format" })]);
  expect(reply!.text).not.toContain("Secret");
  app.core.close();
});

test("stable order stays the default beside a mockup that tries something else", () => {
  const app = start();
  const rule = "Projects keep a stable order by default";
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "Order" })]);
  const trial = "Show me a mockup that sorts by activity";
  app.turn(trial, (ref) => [claim(ref, trial, { kind: "proposal", status: "tentative", statement: "Sorting by activity is tried in a mockup", topic: "Order", corrects: rule })]);
  expect(app.states()).toEqual([`active: ${rule}`, "tentative: Sorting by activity is tried in a mockup"]);
  app.core.close();
});

test("blocked work: the panel is dropped, and the need stays open", () => {
  const app = start();
  const words = "Drop Needs you for now, but blocked work still has to be visible";
  app.turn(words, (ref) => [
    claim(ref, words, { kind: "proposal", status: "dropped", statement: "No Needs you panel for now", topic: "Needs you" }),
    claim(ref, words, { kind: "problem", statement: "Blocked work has to be visible, and there is no solution yet", topic: "Blocked work" }),
  ]);
  expect(app.items().map(({ kind, state }) => `${kind} ${state}`).sort()).toEqual(["problem active", "proposal abandoned"]);
  app.core.close();
});

test("a correction by hand outlives older messages, and a later message may still change it", () => {
  const app = start();
  const { connection } = app.turn(history, (ref) => [claim(ref, history, { topic: "History" })]);
  const [ref] = refsIn(connection.run.prompt);
  expect(app.edit(app.items()[0]!, { action: "correct", text: "History is in the footer" })).toBe("saved");
  app.turn("What else?", () => [claim(ref!, "below the main navigation", { kind: "observation", statement: "Something is below the navigation", topic: "History" })]);
  expect(app.states()).toEqual(["active: History is in the footer"]);
  const later = "Move History to the settings page";
  app.turn(later, (now) => [claim(now, later, { topic: "History", corrects: "History is in the footer" })]);
  expect(app.items().find(({ state }) => state === "active")).toMatchObject({ text: later });
  app.core.close();
});

test("a decision that the person wrote down stays theirs, and both records say the same", () => {
  const app = start();
  const decision = { id: "manual", discussionId: "sidebar", sourceEntryId: null, text: "Two agents may work at once", rationale: "Speed", status: "active" as const };
  app.handle({ type: "decision.save", decision });
  expect(app.items()).toMatchObject([{ decisionId: "manual", scope: { kind: "discussion", discussionId: "sidebar" }, state: "active" }]);
  expect(app.items("redesign")).toEqual([]);
  const later = "Only one agent may work at once";
  app.turn(later, (ref) => [claim(ref, later, { corrects: "Two agents may work at once" })]);
  expect(app.outcomes()).toEqual(["manual-decision"]);

  expect(app.edit(app.items()[0]!, { action: "correct", text: "Three agents may work at once" })).toBe("saved");
  expect(app.handle({ type: "workspace.get" }).decisions).toEqual([{ ...decision, text: "Three agents may work at once" }]);
  expect(app.events.at(-1)).toMatchObject({ type: "memory.changed" });
  app.handle({ type: "decision.save", decision: { ...decision, text: "Three agents may work at once", status: "withdrawn" } });
  // The agent was told, so the memory still says that it is over.
  expect(app.states("sidebar", "agents")).toEqual(["withdrawn: Three agents may work at once"]);
  app.core.close();
});

test("a mistake in the memory costs the report, and never the reply", () => {
  const app = start();
  const add = vi.spyOn(MemoryStore.prototype, "add").mockImplementation(() => {
    throw new Error("broken");
  });
  const { connection } = app.turn(history, (ref) => [claim(ref, history)]);
  add.mockRestore();
  expect(app.handle({ type: "workspace.get" }).runs.at(-1)).toMatchObject({ id: connection.run.runId, status: "completed" });
  expect(app.items()).toEqual([]);
  expect(app.records.some(({ name }) => name === "memory.report-failed")).toBe(true);
  app.core.close();
});

test("a stale report cannot speak for a message that its agent had not read", () => {
  const app = start();
  const connection = app.submit(history);
  connection.say();
  app.steer(connection, "change", "No, put History into the footer");
  connection.report(claim(refsIn(connection.run.prompt)[0]!, history));
  connection.settle("change", "steer-read");
  expect(app.outcomes()).toEqual(["stale"]);
  expect(app.items()).toEqual([]);
  connection.complete();
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([{ state: "open", reason: "rejected", count: 1 }]);
  app.core.close();
});

test("a short choice counts, and a short answer that names nothing does not", () => {
  const app = start();
  for (const [quote, statement] of [["Use npm", "Use npm for packages"], ["No CSS", "The export has no CSS"], ["Yes", "Use one search"], ["Use it", "Use a sidebar"], ["No", "There is no sidebar"], ["Option 2", "There are 2 columns"]] as const) {
    app.turn(quote, (ref) => [claim(ref, quote, { topic: quote, statement })]);
  }
  expect(app.outcomes()).toEqual(["saved", "saved", "bare-assent", "bare-assent", "bare-assent", "bare-assent"]);
  app.core.close();
});

test.each(["preference", "decision"])("two points in one sentence are both kept as a %s, and the same one twice is not", (kind) => {
  const app = start();
  const words = "Use tabs and never semicolons";
  app.turn(words, (ref) => [claim(ref, words, { kind, topic: "Indent", statement: "Use tabs" }), claim(ref, words, { kind, topic: "Style", statement: "Never use semicolons" }), claim(ref, words, { kind, topic: "Indent", statement: "Use tabs" })]);
  expect(app.outcomes()).toEqual(["saved", "saved", "duplicate"]);
  app.core.close();
});

test("a page and its title in a request of the Studio are not the words of the person", () => {
  const app = start();
  const page = "````html\n<pre>```</pre>\n<button>Delete all chats</button>\n````";
  const text = `Change the mockup “Archive everything” (A2): larger title\n\n${designRequest.one}${designRequest.keep}${designPageIntro}${page}\n\nAnd keep the footer`;
  const { reply } = app.turn(text, (ref) => [claim(ref, "Delete all chats"), claim(ref, "Archive everything"), claim(ref, "larger title"), claim(ref, "keep the footer", { topic: "Footer" })]);
  expect(reply!.text).toMatch(/^2 of 4 received\. Item 1: .* Item 2: /);
  expect(app.states()).toEqual(["active: keep the footer", "active: larger title"]);
  app.core.close();
});

test("the selected mockup in front of a message is not the words of the person", () => {
  const app = start();
  const text = withSelectedDesign({ label: "A2", title: "Archive everything", path: null }, "larger title", { html: "<button>Delete all chats</button>" });
  app.turn(text, (ref) => [claim(ref, "Delete all chats"), claim(ref, "Archive everything"), claim(ref, "larger title")]);
  expect(app.states()).toEqual(["active: larger title"]);
  app.core.close();
});

test.each([
  [{ type: "failed", code: "signed-out" }],
  [{ type: "failed", code: "usage-limit" }],
  [{ type: "cancelled" }],
] as const)("a prompt that never left with %o does not count as perhaps read", (end) => {
  const app = start();
  app.submit("First").tell({ ...end, isUnsent: true });
  app.submit("Second").tell(end);
  app.core.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  expect(database.prepare("SELECT status FROM memory_deliveries ORDER BY position").all().map((row) => row.status)).toEqual(["returned", "uncertain"]);
  database.close();
});

test("a long discussion does not hold up the core when many items are reported", () => {
  const app = start();
  const first = app.submit("Tell me everything");
  first.say(`${"Words about the archive and the sidebar. ".repeat(20_000)}Please keep every single chat forever.`);
  first.complete();
  const lines = Array.from({ length: 18 }, (_, index) => `rule${index} about the archive and the sidebar`);
  const copied = ["archive and the sidebar. Please keep", "Please keep every single chat forever"];
  const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
  app.turn([...lines, ...copied].join("\n"), (ref) => [...lines, ...copied].map((line, index) => claim(ref, line, { topic: `Rule ${index}` })));
  // The ideas split the same reply into sentences.
  const long = segment.mock.calls.filter(([text], index) => text.length > 500_000 && (segment.mock.contexts[index] as Intl.Segmenter).resolvedOptions().granularity === "word");
  segment.mockRestore();
  expect(app.outcomes()).toEqual([...lines.map(() => "saved"), "agent-words", "agent-words"]);
  expect(long).toHaveLength(1);
  app.core.close();
});

const offer = "Three directions for the comment overlay:\n\n1. **Gentle reveal**: the overlay fades in within 200 ms\n2. **Snap**: it appears at once\n\nAnd for the button:\n\n### Even simpler\nCommit with agent";
/** The agent offers something, and the person chooses in the next message. */
function choose(text: string, items: (ref: string) => unknown[], reply = offer) {
  const app = start();
  const first = app.submit("Suggest some directions");
  first.say(reply);
  first.complete();
  return { app, ...app.turn(text, items) };
}

test.each([
  ["Use the first mockup for the overlay", "Use the Gentle reveal entrance from the first mockup for the comment overlay"],
  ["Use the even simpler wording", "Use the shorter ‘Even simpler’ wording for the commit button"],
  ["Option 1 for the overlay please", "Use option 1 for the overlay"],
])("“%s” is not settled while nobody can tell what it means", (quote, statement) => {
  const { app, reply } = choose(quote, (ref) => [claim(ref, quote, { statement })]);
  expect(reply).toMatchObject({ isError: true, text: expect.stringContaining("not settled") });
  expect(app.outcomes()).toEqual(["unclear"]);
  expect(app.states()).toEqual([`tentative: ${statement}`]);
  app.core.close();
});

test("an agent that says what was chosen settles it", () => {
  const app = start();
  const first = app.submit("Suggest some directions");
  first.say(offer);
  first.complete();
  const quote = "The first one";
  const second = app.submit(quote);
  const [ref] = refsIn(second.run.prompt);
  expect(second.report(claim(ref!, quote, { statement: "Use the first mockup for the overlay" }))).toMatchObject({ isError: true });
  expect(second.report(claim(ref!, quote, { statement: "The comment overlay fades in within 200 ms" }))).toMatchObject({ isError: false });
  second.say();
  second.complete();
  expect(app.outcomes()).toEqual(["unclear", "replaced"]);
  expect(app.states()[0]).toBe("active: The comment overlay fades in within 200 ms");
  app.core.close();
});

test("a clear statement takes the place of the vague one from the same words", () => {
  const app = start();
  const first = app.submit("Suggest some directions");
  first.say(offer);
  first.complete();
  const quote = "Use the first mockup for the overlay";
  const second = app.submit(quote);
  const [ref] = refsIn(second.run.prompt);
  second.report(claim(ref!, quote));
  second.report(claim(ref!, quote, { statement: "The comment overlay fades in within 200 ms" }));
  second.say();
  second.complete();
  expect(app.outcomes()).toEqual(["unclear", "replaced"]);
  expect(app.states()).toEqual([`superseded: ${quote}`, "active: The comment overlay fades in within 200 ms"].sort());
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([]);
  app.core.close();
});

test("a clear statement also ends the older decision that the vague one was about", () => {
  const app = start();
  const old = "The comment overlay appears at once";
  app.turn(old, (ref) => [claim(ref, old, { topic: "Overlay" })]);
  const first = app.submit("Suggest some directions");
  first.say(offer);
  first.complete();
  const quote = "Use the first mockup for the overlay";
  const clear = "The comment overlay fades in within 200 ms";
  const second = app.submit(quote);
  const [ref] = refsIn(second.run.prompt);
  second.report(claim(ref!, quote, { topic: "Overlay", corrects: old }));
  expect(app.states()).toContain(`active: ${old}`);
  second.report(claim(ref!, quote, { topic: "Overlay", statement: clear, corrects: old }));
  second.complete();
  expect(app.states()).toEqual([`active: ${clear}`, `superseded: ${old}`, `superseded: ${quote}`].sort());
  app.core.close();
});

test("what no reply shows stays unsettled, however sure the agent is", () => {
  const quote = "Use the first mockup for the overlay";
  const { app } = choose(quote, (ref) => [claim(ref, quote, { statement: "Panels slide upwards with a purple shadow" })], "Here are the mockups.");
  expect(app.states()).toEqual(["tentative: Panels slide upwards with a purple shadow"]);
  app.core.close();
});

test("words that only look like a pointer are settled as before", () => {
  const quotes = ["Label the button ‘Save draft’, and use that wording everywhere", "Preselect the second option in the menu", "Keep the previous version of a file when saving", "Use the ‘Save draft’ wording for the button", "Offer to take back the last draft", "A brief carries the approved mockup"];
  const app = start();
  for (const quote of quotes) app.turn(quote, (ref) => [claim(ref, quote, { topic: quote.slice(0, 20) })]);
  expect(app.outcomes()).toEqual(quotes.map(() => "saved"));
  app.core.close();
});

const slow = "Exports take minutes to finish";
const reportSlow = (ref: string) => [claim(ref, slow, { kind: "problem", topic: "Exports" })];
const solved = (ref: string, quote: string, more = {}) => claim(ref, quote, { kind: "problem", status: "solved", topic: "Exports", statement: "Exports are fast now", corrects: slow, ...more });

test("a problem that the person calls solved is open no longer, and keeps its words", () => {
  const app = start();
  app.turn(slow, reportSlow);
  const quote = "The slow exports have now been fixed, it doesn't happen anymore";
  app.turn(quote, (ref) => [solved(ref, quote)]);
  expect(app.outcomes()).toEqual(["saved", "solved"]);
  expect(app.states()).toEqual([`resolved: ${slow}`]);
  const asked = app.submit("What about exports?", { discussionId: "redesign" });
  expect(asked.run.prompt).not.toContain(slow);
  asked.complete();
  // The same report again changes nothing, and only a later message can bring it back.
  app.turn("Exports take minutes to finish again", (ref) => [claim(ref, "Exports take minutes to finish", { kind: "problem", topic: "Exports" })]);
  expect(app.states()).toEqual([`active: ${slow}`, `resolved: ${slow}`]);
  // The person can take it back by hand.
  const item = app.items().find(({ state }) => state === "resolved")!;
  expect(app.edit(item, { action: "undo" })).toBe("saved");
  expect(app.states()).toEqual([`active: ${slow}`, `active: ${slow}`]);
  app.core.close();
});

test("a decision, an approval or a wish leaves the problem open", () => {
  const app = start();
  app.turn(slow, reportSlow);
  const plan = "Exports will run in the background";
  app.turn(plan, (ref) => [claim(ref, plan, { topic: "Exports", corrects: slow })]);
  for (const quote of ["Approved, the brief is good to go", "Exports should be fixed by this", "Is it fixed now?", "Exports are still not fixed", "Once it is solved we can go on"]) app.turn(quote, (ref) => [solved(ref, quote)]);
  expect(app.outcomes()).toEqual(["saved", "saved", ...Array.from({ length: 5 }, () => "not-solved")]);
  expect(app.states()).toEqual([`active: ${plan}`, `active: ${slow}`].sort());
  app.core.close();
});
