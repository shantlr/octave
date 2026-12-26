import type { Entry } from "@octave/contracts";
import { expect, test } from "vitest";
import { propose, topicOf } from "../src/ideas/suggest.ts";

const entry = (text: string, role: Entry["role"] = "user", id = "e"): Entry => ({ id, discussionId: "d", runId: "r", role, text });
const texts = (text: string, role?: Entry["role"]) => propose(entry(text, role)).map((proposal) => proposal.text);
const quotes = (text: string, role?: Entry["role"]) => propose(entry(text, role)).flatMap(({ passages }) => passages.map(({ quote }) => quote));

test.each([
  ["At some point we could also support voice commands.", "Support voice commands."],
  ["Maybe later: a mobile view for approvals", "A mobile view for approvals"],
  ["We could show the cost per project later.", "Show the cost per project"],
  ["Let’s leave voice commands for later.", "Voice commands"],
  ["Park this: Explore voice commands", "Explore voice commands"],
  ["Voice commands, maybe later", "Voice commands"],
  ["Eventually I'd like to sync notes between two laptops.", "Sync notes between two laptops."],
  ["It would be nice to group notes by theme someday.", "Group notes by theme"],
  ["Not now, but a dark theme would help at night.", "A dark theme would help at night."],
  ["We should revisit the sidebar width later on.", "Revisit the sidebar width"],
  ["A keyboard shortcut for notes is a nice-to-have.", "A keyboard shortcut for notes is a nice-to-have."],
  ["Phone approvals are out of scope for now.", "Phone approvals are out of scope for now."],
  ["We shouldn't add dark mode now, maybe later.", "Add dark mode"],
  ["Let’s not move the sidebar right now, maybe later.", "Move the sidebar"],
  ["We could save drafts later.", "Save drafts"],
])("%s", (message, expected) => {
  expect(texts(message)).toEqual([expected]);
  expect(quotes(message)).toEqual([message]);
});

test.each([
  "Maybe we use a table here.",
  "Later in the file, the type is checked.",
  "The request comes back later than expected.",
  "The cache is eventually consistent.",
  "At some point the server stopped answering.",
  "You can change this later in the settings.",
  "Don't park this, we need it today.",
  "Do not leave the tests for later.",
  "We should not put this in the backlog.",
  "Never keep a token for later.",
  "We could have done that later.",
  "Keep the current width for now.",
  "Defer the call until the page is ready.",
  "Store the token for later use.",
  "See you later!",
  "Later, the server crashed.",
  "Not yet, two tests still fail.",
  "Choose “Maybe later” to close it.",
  "We could use a table here.",
  "Maybe later.",
])("nothing is put off in: %s", (message) => {
  expect(texts(message)).toEqual([]);
});

test("a sentence that only refers to another one takes it along", () => {
  expect(propose(entry("Decision: keep the name. Voice commands would help on the phone. Let's come back to that later."))).toEqual([
    { text: "Voice commands would help on the phone.", topic: "voice commands help on phone", passages: [{ entryId: "e", quote: "Voice commands would help on the phone. Let's come back to that later." }] },
  ]);
});

test("an answer is about the question before it, and shows both", () => {
  const question = entry("Checkout works again.\n\nShould I also add a **printable** ticket?", "agent", "before");
  expect(propose(entry("Maybe later"), question)).toEqual([
    { text: "Should I also add a printable ticket?", topic: "printable ticket", passages: [{ entryId: "before", quote: "Should I also add a printable ticket?" }, { entryId: "e", quote: "Maybe later" }] },
  ]);
  expect(propose(entry("Maybe later"), entry("Checkout works again.", "agent"))).toEqual([]);
});

test("code, quotes, tables and headings are not proposals, and a reply loses its marks", () => {
  const reply = ["# Maybe later: headings", "> We could quote this later.", "```", "// we could cache this later", "```", "| We could | later |", "- We could **cache** the `fares` [per day](https://example.com) later."].join("\n");
  expect(quotes(reply, "agent")).toEqual(["We could cache the fares per day later."]);
});

test("the same thought in other words has the same topic, and counts once in a message", () => {
  expect(topicOf("At some point we could also support voice commands.")).toBe(topicOf("Maybe support voice commands later?"));
  expect(texts("Maybe support voice commands later. At some point we could also support voice commands.")).toHaveLength(1);
});

test("different thoughts stay apart", () => {
  expect(texts("Add C++ support, maybe later. Add C support, maybe later. Add C# support, maybe later.")).toHaveLength(3);
  expect(texts("We could save drafts later. We could move drafts later.")).toHaveLength(2);
  expect(topicOf("Let's save voice commands for later.")).toBe(topicOf("Maybe voice commands later"));
  expect(quotes("Voice commands would help. We should not add this now, maybe later.")).toEqual(["Voice commands would help. We should not add this now, maybe later."]);
});

// These calls are synchronous. Count CPU work even when other workers compete for time.
function cpuMilliseconds(start: NodeJS.CpuUsage) {
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}

test.each(["[", " _a", "*a ", "[a](", "**a", "`a ", "__a"])("a long line of %j takes no time that grows with its square", (part) => {
  const time = (length: number) => {
    const started = process.cpuUsage();
    texts(part.repeat(length / part.length), "agent");
    return cpuMilliseconds(started);
  };
  expect(time(300_000)).toBeLessThan(1500);
});

test("a very long message is read quickly", () => {
  const started = process.cpuUsage();
  expect(texts(`${"leave this and keep that ".repeat(4000)}\nVoice commands, maybe later`)).toEqual(["Voice commands"]);
  texts("we could save this ".repeat(20).concat("\n").repeat(250));
  expect(cpuMilliseconds(started)).toBeLessThan(2000);
});
