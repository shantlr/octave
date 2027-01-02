import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyBrief, plainLine } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { sampleSelection } from "../src/sample-catalog.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";

let folder: string, store: Store;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-history-"));
  store = new Store(databasePath(folder));
  for (const [index, id] of ["shop", "docs"].entries()) store.addProject({ id, name: id, color: "#000", agentOverride: null }, index);
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

/** Every second message is from the person, beginning with the first. */
function talk(id: string, homeProjectId: string, texts: string[], linkedProjectIds: string[] = []) {
  store.addDiscussion({ id, homeProjectId, title: id, isTitleProvisional: false, linkedProjectIds, closedAt: "2026-03-01T09:00:00.000Z", agent: null });
  store.addRun({ id: `run-${id}`, discussionId: id, submissionId: `s-${id}`, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
  for (const [index, text] of texts.entries()) store.addEntry({ id: `${id}-${index}`, discussionId: id, runId: `run-${id}`, role: index % 2 ? "agent" : "user", text });
}
const search = (query: string, projectId = "shop") => store.searchHistory(projectId, query).map(({ entryId }) => entryId).sort();

/** `work` came from `plan`. */
function implement(work: string, plan: string, projectId: string, scope: object = {}) {
  // An open store does not share its database.
  store.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  database.prepare("INSERT INTO project_repositories(id,project_id,path,position) VALUES('repo',?,'sample',1)").run(projectId);
  database.prepare(`INSERT INTO implementations(id,launch_id,request,discussion_id,planning_discussion_id,repository_id,scope,base_ref,agent,created_at,base,status,setup_state)
    VALUES('work','launch','{}',?,?,'repo',?,'main','{}','2026-03-01','abc','started','none')`).run(work, plan, JSON.stringify(scope));
  database.close();
  store = new Store(databasePath(folder));
}

test("a search finds the first message with every word, in each discussion of the project", () => {
  talk("prices", "shop", ["Show the price", "The price has a currency", "Which currency for the price?"]);
  talk("linked", "docs", ["Describe the currency of each price"], ["shop"]);
  talk("foreign", "docs", ["A price and its currency"]);
  expect(search("price")).toEqual(["linked-0", "prices-0"]);
  expect(search("CURRENCY, price")).toEqual(["linked-0", "prices-1"]);
  expect(search("price harbor")).toEqual([]);
  expect(search("price", "docs")).toEqual(["foreign-0", "linked-0"]);
});

test("the last word can be unfinished, and signs of a query language are only signs", () => {
  talk("prices", "shop", ["Show the currency"]);
  expect(search("curr")).toEqual(["prices-0"]);
  expect(search("rency")).toEqual([]);
  for (const query of ["", "  ", "*", '"', "()"]) expect(search(query)).toEqual([]);
  for (const query of ['"currency', "show AND NOT) currency"]) expect(() => search(query)).not.toThrow();
});

test("a passage has the words around the match, and stays short", () => {
  talk("prices", "shop", [`${"before ".repeat(200)}the\n\ncurrency of ${"after ".repeat(200)}`]);
  talk("data", "shop", [`${"x".repeat(5000)} currency ${"y".repeat(5000)}`]);
  const passages = new Map(store.searchHistory("shop", "currency").map(({ discussionId, passage }) => [discussionId, passage]));
  for (const id of ["prices", "data"]) {
    const passage = passages.get(id)!;
    expect(passage.filter(({ isMatch }) => isMatch)).toEqual([{ text: "currency", isMatch: true }]);
    expect(passage.map(({ text }) => text).join("").length).toBeLessThan(260);
  }
  expect(passages.get("prices")!.map(({ text }) => text).join("")).toContain("before the currency of after");
});

test("a passage shows the words together, and finds them with or without accents", () => {
  talk("prices", "shop", [`The price. ${"Nothing here. ".repeat(40)}The PRICE in our café, then İstanbul.`]);
  const passageOf = (query: string) => store.searchHistory("shop", query)[0]!.passage;
  expect(passageOf("cafe price").filter(({ isMatch }) => isMatch).map(({ text }) => text)).toEqual(["PRICE", "café"]);
  expect(passageOf("CAFÉ").find(({ isMatch }) => isMatch)?.text).toBe("café");
});

test("a passage has no signs of Markdown", () => {
  talk("prices", "shop", ["## The **currency** of `price`"]);
  expect(store.searchHistory("shop", "currency")[0]!.passage).toEqual([{ text: "The ", isMatch: false }, { text: "currency", isMatch: true }, { text: " of price", isMatch: false }]);
});

test("an implementation in another project belongs to the same work, in both directions", () => {
  talk("plan", "docs", ["Plan the currency"]);
  talk("work", "shop", ["Build the currency"]);
  implement("work", "plan", "shop");
  expect(search("currency", "shop")).toEqual(["plan-0", "work-0"]);
  expect(search("currency", "docs")).toEqual(["plan-0", "work-0"]);
});

test("an opened implementation brings its discussion along, which still says how its last run went", () => {
  talk("plan", "shop", ["Plan the price"]);
  talk("work", "shop", ["Build the price"]);
  for (const id of ["plan", "work"]) store.setClosedAt(id, null);
  implement("work", "plan", "shop", { type: "goal", title: "Price", markdown: "Build the price." });
  const view = store.snapshot({ opened: ["work"], ideas: [], drafts: [] });
  expect(view.details!.toSorted()).toEqual(["plan", "work"]);
  expect(Object.keys(view.older)).toEqual(["work"]);
  expect(view.runs.map(({ id }) => id).sort()).toEqual(["run-plan", "run-work"]);
  expect(view.entries.map(({ discussionId }) => discussionId)).toEqual(["work"]);
  expect(view.implementations[0]!.scope.markdown).toBe("Build the price.");
  expect(store.snapshot({ opened: ["plan"], ideas: [], drafts: [] }).implementations[0]!.scope).toEqual({ type: "goal", title: "Price", markdown: "" });
});

test("a topic is the first message of the person when there is no goal", () => {
  talk("prices", "shop", ["Show the price", "It is there", "Thanks"]);
  talk("empty", "shop", []);
  talk("foreign", "docs", ["Something else"]);
  expect(store.firstPrompt("prices")).toBe("Show the price");
  expect(store.firstPrompt("empty")).toBeNull();
  expect(store.firstPrompt("foreign")).toBe("Something else");
  expect(store.firstPrompt("missing")).toBeNull();
  expect(store.historyTopics(["prices", "empty", "missing"])).toEqual([{ discussionId: "prices", opening: "Show the price" }]);
});

test("a topic is the goal of a brief, a plan or the work, and then nobody reads the messages", () => {
  for (const id of ["brief", "planned", "blank", "work"]) talk(id, "shop", [`Hello from ${id}`]);
  const document = "Show the **total**.\n\n## Acceptance checks\n- One";
  store.briefs.save("brief", { ...emptyBrief, goal: "Show the price.\n\nAnd more." });
  store.briefs.save("planned", { ...emptyBrief, goal: "Old", plan: { branch: "main", outcomes: [{ id: "a", title: "A", document, requires: [], mockups: [] }] } });
  store.briefs.save("blank", { ...emptyBrief, goal: "---" });
  implement("work", "brief", "shop", { type: "brief", title: "Price", markdown: "# Price\n\nProject: Shop\n\n## Goal\n\nExport the price.\n\n## Acceptance checks\n\n- One\n" });
  const topics = new Map(store.historyTopics(["brief", "planned", "blank", "work"]).map(({ discussionId, ...topic }) => [discussionId, topic]));
  expect(Object.fromEntries(topics)).toEqual({ brief: { goal: "Show the price." }, planned: { goal: "Show the total." }, blank: { opening: "Hello from blank" }, work: { goal: "Export the price." } });
});

test("a line has the first words and no Markdown", () => {
  expect(plainLine("\n---\n\n## The [price](https://example.com)\nof `total`\n\nMore")).toBe("The price of total");
  expect(plainLine("- one\n- two")).toBe("one two");
  expect(plainLine("snake_case stays, 2 * 3 too")).toBe("snake_case stays, 2 * 3 too");
});
