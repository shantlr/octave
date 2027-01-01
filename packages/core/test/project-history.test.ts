import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
function implement(work: string, plan: string, projectId: string) {
  // An open store does not share its database.
  store.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  database.prepare("INSERT INTO project_repositories(id,project_id,path,position) VALUES('repo',?,'sample',1)").run(projectId);
  database.prepare(`INSERT INTO implementations(id,launch_id,request,discussion_id,planning_discussion_id,repository_id,scope,base_ref,agent,created_at,base,status,setup_state)
    VALUES('work','launch','{}',?,?,'repo','{}','main','{}','2026-03-01','abc','started','none')`).run(work, plan);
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

test("an opening is the first message of the person", () => {
  talk("prices", "shop", ["Show the price", "It is there", "Thanks"]);
  talk("empty", "shop", []);
  talk("foreign", "docs", ["Something else"]);
  expect(store.firstPrompt("prices")).toBe("Show the price");
  expect(store.firstPrompt("empty")).toBeNull();
  expect(store.firstPrompt("foreign")).toBe("Something else");
  expect(store.firstPrompt("missing")).toBeNull();
  expect(store.historyOpenings("shop")).toEqual([{ discussionId: "prices", text: "Show the price" }]);
});
