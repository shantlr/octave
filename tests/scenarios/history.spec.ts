import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyBrief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { Archives } from "../../packages/core/src/archives.ts";
import { sampleSelection } from "../../packages/core/src/sample-catalog.ts";
import { Store } from "../../packages/core/src/store.ts";
import { openBrainstorm } from "../../packages/core/src/designs/workspace.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";

type Outcome = "merged" | "dropped" | "open" | "closed";
interface Sample {
  id: string;
  title: string;
  /** Days before today, and the time of that day. */
  closed: [days: number, hour: number, minute: number] | null;
  goal?: string;
  talk: string[];
  work?: { title?: string; outcome: Outcome; talk: string[]; isOpen?: boolean }[];
}

const samples: Sample[] = [
  { id: "receipts", title: "Receipts by email", closed: [0, 0, 2], goal: "Customers get a receipt by email after each order.", talk: ["Customers ask for their receipts.", "A receipt can go out as soon as an order is paid."], work: [{ outcome: "merged", talk: ["Build the receipts.", "Done. Each paid order now sends a **receipt**."] }] },
  { id: "search", title: "Search in the catalog", closed: null, goal: "People find a product by its name.", talk: ["Let people search the catalog.", "Names are enough for a first version."], work: [{ outcome: "merged", talk: ["Build the search.", "The catalog has a search field."] }] },
  { id: "stock", title: "Stock on several shelves", closed: [1, 21, 9], goal: "A product can lie on more than one shelf.", talk: ["Could one product have several shelves?", "Yes. Each shelf keeps a count of its own."], work: [{ outcome: "merged", talk: ["Build the shelves.", "Products can have several shelves now."] }, { title: "Move stock between shelves", outcome: "open", isOpen: true, talk: ["Build the move.", "I am adding the move of old stock."] }] },
  { id: "labels", title: "Labels before the first print", closed: [1, 11, 18], goal: "Clean up the labels before the first print.", talk: ["The labels look messy.", "A test print shows which labels remain."], work: [{ outcome: "dropped", talk: ["Prepare the labels.", "The test print is ready for you to look at."] }] },
  { id: "names", title: "Names for the storage room", closed: [1, 10, 2], talk: ["What should we call the room behind the shop?", "Storage is short, and it also fits a shelf in a cellar."] },
  { id: "currency", title: "Prices in other currencies", closed: [40, 16, 43], goal: "Prices show in the currency of the customer.", talk: ["Show prices in other currencies.", "The rates can be saved once a day."], work: [{ outcome: "closed", talk: ["Build the currencies.", "I need an account for the rates."] }] },
];

const storagePath = (octave: Instance) => join(octave.launch.profile.root, "data", "octave.db");

function when([days, hour, minute]: [number, number, number]) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

/** Finished work of an invented shop, written while Octave is closed. */
async function openWithHistory(lab: Lab, { prepare, damage = "" }: { prepare?: (octave: Instance, store: Store) => Promise<void> | void; damage?: string } = {}) {
  const first = await lab.open("history", { scenario: "project-knowledge" });
  await first.quit();
  const store = new Store(storagePath(first));
  const works: { id: string; planning: string; title: string; outcome: Outcome; at: string }[] = [];
  const add = (id: string, title: string, closedAt: string | null, talk: string[]) => {
    store.addDiscussion({ id, title, isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: null, agent: null });
    for (let at = 0; at < talk.length; at += 2) {
      const runId = `run-${id}-${at}`;
      store.addRun({ id: runId, discussionId: id, submissionId: `s-${id}-${at}`, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
      store.addEntry({ id: `${runId}-request`, discussionId: id, runId, role: "user", text: talk[at]! });
      store.addEntry({ id: `${runId}-reply`, discussionId: id, runId, role: "agent", text: talk[at + 1]! });
    }
    store.setClosedAt(id, closedAt);
  };
  for (const { id, title, closed, goal, talk, work = [] } of samples) {
    add(id, title, closed && when(closed), talk);
    if (goal) store.briefs.save(id, { ...emptyBrief, goal });
    for (const [index, { title: own = title, outcome, talk, isOpen }] of work.entries()) {
      const at = when(closed ?? [0, 0, 1]);
      add(`${id}-${index}`, own, isOpen ? null : at, talk);
      works.push({ id: `${id}-${index}`, planning: id, title: own, outcome, at });
    }
  }
  await prepare?.(first, store);
  store.close();

  const database = new DatabaseSync(storagePath(first));
  database.prepare("INSERT INTO project_repositories(id, project_id, path, position) VALUES ('shop', ?, 'shop', 1)").run(fixtureIds.octave);
  for (const { id, planning, title, outcome, at } of works) {
    const goal = samples.find((sample) => sample.id === planning)!.goal!;
    const scope = { type: "brief", revisionId: `brief-${id}`, number: 1, title, markdown: `# ${title}\n\nProject: Shop\n\n## Goal\n\n${goal}\n` };
    database.prepare(`INSERT INTO implementations(id, launch_id, request, discussion_id, planning_discussion_id, repository_id, scope, base_ref, agent, created_at, base, status, setup_state)
      VALUES (?, ?, '{}', ?, ?, 'shop', ?, 'refs/heads/main', ?, ?, 'abc', 'started', 'none')`).run(`work-${id}`, `launch-${id}`, id, planning, JSON.stringify(scope), JSON.stringify(sampleSelection), at);
    if (outcome === "merged") database.prepare(`INSERT INTO implementation_completions(id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at, status, merged_at, cleanup)
      VALUES (?, ?, 'squash', 'refs/heads/work', 'a', 'refs/heads/main', 'b', 'c', 'd', ?, 'merged', ?, 'removed')`).run(`merge-${id}`, `work-${id}`, at, at);
    if (outcome === "dropped") database.prepare("INSERT INTO memory_lifecycle_events(implementation_id, key, kind, witness, detail, at) VALUES (?, ?, 'dropped', 'person', '{}', ?)").run(`work-${id}`, `drop-${id}`, at);
  }
  database.exec(`PRAGMA ignore_check_constraints = ON; ${damage}`);
  database.close();

  const octave = await lab.open("history", { scenario: "project-knowledge" });
  const { page } = octave;
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.getByRole("button", { name: "Octave", exact: true }).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("region", { name: "History", exact: true });
  const reader = page.getByRole("region", { name: "Conversation", exact: true });
  return {
    octave, page, history, reader,
    entry: (title: string) => history.locator(".history-work").filter({ has: page.locator(".history-row").first().getByText(title, { exact: true }) }),
    row: (id: string) => history.locator(`[data-session="${id}"]`),
    labels: (id: string) => history.locator(`[data-session="${id}"] .history-label`),
    talk: reader.getByRole("region", { name: "Messages" }),
    search: page.getByRole("searchbox", { name: "Search history" }),
    open: () => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).discussions.filter(({ closedAt }) => closedAt === null).map(({ id }) => id).sort()),
    shot: (name: string) => page.screenshot({ path: `test-reports/screenshots/history-${name}.png`, animations: "disabled", scale: "css" }),
  };
}

test("the timeline has one entry for each piece of work, with every outcome", async ({ lab }) => {
  const { octave, page, history, row, labels, shot } = await openWithHistory(lab);
  await expect(history.getByRole("heading").first()).toHaveText("Today");
  await expect(history.getByRole("heading").nth(1)).toHaveText("Yesterday");
  await expect(history.locator(".history-work")).toHaveCount(samples.length);
  await expect(row("receipts").locator("small")).toHaveText("Customers get a receipt by email after each order.");
  // Without a brief, the first message says what it was about.
  await expect(row("names").locator("small")).toHaveText("What should we call the room behind the shop?");
  const expected: Record<string, string[]> = {
    receipts: [], "receipts-0": ["Merged"], search: ["Open"], "search-0": ["Merged"], stock: [], "stock-0": ["Merged"], "stock-1": ["Open"],
    labels: [], "labels-0": ["Dropped"], names: ["Discussion only"], currency: [], "currency-0": ["Closed"],
  };
  for (const [id, texts] of Object.entries(expected)) await expect(labels(id), id).toHaveText(texts);
  await expect(row("stock-0").locator(".history-name")).toHaveText("Implementation");
  await expect(row("stock-1").locator(".history-name")).toHaveText("Move stock between shelves");
  await shot("timeline");

  await page.getByRole("button", { name: "Dropped", exact: true }).click();
  await expect(history.locator(".history-work")).toHaveCount(1);
  await page.getByRole("button", { name: "Discussion only", exact: true }).click();
  await expect(history.locator(".history-work")).toHaveCount(1);
  await expect(row("names")).toBeVisible();
  await octave.quit();
});

test("a search finds messages, and the reader goes to the place and back", async ({ lab }) => {
  const long = Array.from({ length: 90 }, (_, index) => (index % 2 ? `Answer ${index}. ${"It stays like this. ".repeat(12)}` : `Question ${index}`));
  long[21] = "The **turquoise** crates go to the cellar.";
  const { octave, page, history, reader, row, talk, search, open, shot } = await openWithHistory(lab, { prepare: (_, store) => {
    store.addDiscussion({ id: "long", title: "Crates and boxes", isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: null, agent: null });
    for (let at = 0; at < long.length; at += 2) {
      store.addRun({ id: `long-${at}`, discussionId: "long", submissionId: `long-${at}`, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
      for (const [offset, role] of (["user", "agent"] as const).entries()) store.addEntry({ id: `long-${at + offset}`, discussionId: "long", runId: `long-${at}`, role, text: long[at + offset]! });
    }
    store.setClosedAt("long", when([60, 9, 0]));
  } });
  const before = await open();

  await test.step("a title, a message of an implementation, and nothing", async () => {
    await search.fill("storage");
    await expect(history.locator(".history-work")).toHaveCount(1);
    await expect(row("names").locator("mark").first()).toHaveText("storage");
    await search.fill("account rates");
    await expect(row("currency-0").locator("small")).toHaveText("I need an account for the rates.");
    // A title and its passage are marked, and Markdown is not shown.
    await expect(row("currency-0").locator("mark")).toHaveText(["account", "rates"]);
    await shot("search");
    await search.fill("zeppelin");
    await expect(history.getByRole("status")).toHaveText("Nothing in history matches these words.");
  });

  await test.step("the reader loads earlier messages until the match is there", async () => {
    await search.fill("turquoise");
    await row("long").click();
    await expect(talk.getByText("The turquoise crates go to the cellar.")).toBeInViewport();
    await expect.poll(() => page.evaluate(() => [...((globalThis as any).CSS.highlights.get("source") ?? [])].map(String))).toEqual(["turquoise"]);
    // Every filter stays in sight beside the reader.
    for (const name of ["All", "Merged", "Dropped", "Discussion only"]) await expect(history.getByRole("button", { name, exact: true }).first()).toBeInViewport({ ratio: 1 });
    await shot("reader-match");
    // Nothing was opened by reading it.
    expect(await open()).toEqual(before);
  });

  await test.step("closing keeps the search, the filter and the place", async () => {
    await page.keyboard.press("Escape");
    await expect(reader).toHaveCount(0);
    await expect(search).toHaveValue("turquoise");
    await expect(row("long")).toBeFocused();
    await search.fill("");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 420 });
    // The click would scroll to the row by itself.
    await row("names").evaluate((item: any) => item.scrollIntoView({ block: "center" }));
    const place = await history.evaluate((list: any) => list.scrollTop);
    expect(place).toBeGreaterThan(200);
    await row("names").click();
    await expect(talk).toContainText("What should we call the room");
    await reader.getByRole("button", { name: "Close reader" }).click();
    await expect.poll(() => history.evaluate((list: any) => list.scrollTop)).toBe(place);
  });

  await test.step("the arrows go through the rows, and the reader follows", async () => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await row("stock").click();
    await page.keyboard.press("ArrowDown");
    await expect(row("stock-0")).toBeFocused();
    await expect(reader.getByRole("heading", { level: 2 }).first()).toHaveText("Stock on several shelves");
    await expect(talk).toContainText("Approved brief");
    await expect(talk).toContainText("Products can have several shelves now.");
    await shot("reader");
    await page.keyboard.press("ArrowDown");
    await expect(reader).toContainText("Implementation from Stock on several shelves");
    await expect(reader.getByRole("button", { name: "Go to session" })).toBeVisible();
  });

  await test.step("a narrow window shows the reader alone, with a way to the other sessions", async () => {
    await page.setViewportSize({ width: 900, height: 720 });
    await expect(history).toBeHidden();
    await reader.getByRole("button", { name: "Discussion", exact: true }).click();
    await expect(talk).toContainText("Each shelf keeps a count of its own.");
    await shot("reader-narrow");
    await page.keyboard.press("Escape");
    await expect(history).toBeVisible();
    await expect(row("stock")).toBeFocused();
    await shot("timeline-narrow");
  });
  await octave.quit();
});

test("Reopen brings back only the session that is read, also a compressed one", async ({ lab }) => {
  const { octave, page, reader, row, talk, open } = await openWithHistory(lab, { prepare: async ({ launch }, store) => {
    const projects = join(launch.profile.root, "projects");
    const workspace = openBrainstorm(projects, fixtureIds.octave, "labels");
    mkdirSync(join(workspace, "notes"), { recursive: true });
    writeFileSync(join(workspace, "notes", "print.txt"), "Two columns");
    const archives = new Archives(store, projects, () => true, () => { throw new Error("The sample was not compressed"); });
    await archives.run(Date.now() + 3 * 86_400_000);
    archives.close();
    expect(existsSync(workspace)).toBe(false);
  } });
  const before = await open();
  const archived = join(octave.launch.profile.root, "projects", fixtureIds.octave, "archived");
  expect(readdirSync(archived)).toContain("labels.zip");

  await row("labels").click();
  await expect(talk).toContainText("A test print shows which labels remain.");
  expect(readdirSync(archived)).toContain("labels.zip");
  await reader.getByRole("button", { name: "Reopen Labels before the first print" }).click();
  await expect(page.locator(".conversation")).toContainText("A test print shows which labels remain.");
  expect(await open()).toEqual([...before, "labels"].sort());
  expect(readdirSync(archived)).not.toContain("labels.zip");
  expect(existsSync(join(octave.launch.profile.root, "projects", fixtureIds.octave, "discussions", "labels"))).toBe(true);

  await test.step("the discussion is open now, and its implementation is not", async () => {
    await page.getByRole("button", { name: "Octave", exact: true }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(row("labels").locator(".history-label")).toHaveText(["Open"]);
    await expect(row("labels-0").locator(".history-label")).toHaveText(["Dropped"]);
    await row("labels").click();
    await reader.getByRole("button", { name: "Go to session" }).click();
    await expect(page.locator(".conversation")).toContainText("A test print shows which labels remain.");
  });
  await octave.quit();
});

test("a finished thread comes back in its discussion, and not without it", async ({ lab }) => {
  const { octave, page, reader, row, talk, open } = await openWithHistory(lab, { prepare: (_, store) => {
    for (const mainId of ["search", "names"]) {
      const id = `thread-${mainId}`;
      store.addDiscussion({ id, title: "Spelling", isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: null, agent: null, focus: { mainId, question: "Which spelling?" } });
      store.addRun({ id: `run-${id}`, discussionId: id, submissionId: `s-${id}`, status: "cancelled", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
      store.addEntry({ id: `${id}-request`, discussionId: id, runId: `run-${id}`, role: "user", text: "Which spelling do we use?" });
      store.setClosedAt(id, when([0, 0, 1]));
    }
  } });
  const before = await open();
  const reopen = reader.getByRole("button", { name: "Reopen Spelling" });
  await row("thread-names").click();
  await expect(reader).toContainText("Thread from Names for the storage room");
  await expect(talk).toContainText("Stopped. What arrived until then is kept.");
  await expect(reopen).toBeDisabled();
  await expect(reader).toContainText("Reopen the discussion first");
  await row("thread-search").click();
  await reopen.click();
  await expect(page.getByRole("navigation", { name: "Brainstorm threads" }).getByRole("button", { name: "Spelling" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".conversation")).toContainText("Which spelling do we use?");
  expect(await open()).toEqual([...before, "thread-search"].sort());
  await octave.quit();
});

test("messages that cannot be read stay with their discussion, and a failed reopen says so", async ({ lab }) => {
  const { octave, page, history, reader, row, talk, search, open, shot } = await openWithHistory(lab, { damage: "UPDATE runs SET usage = '{broken' WHERE discussion_id = 'names'" });
  await row("names").click();
  await expect(talk.getByRole("alert")).toContainText("Octave cannot read the messages of this session.");
  await shot("unreadable");
  await row("receipts").click();
  await expect(talk).toContainText("A receipt can go out as soon as an order is paid.");
  await search.fill("shelf");
  await expect(history.locator(".history-work")).toHaveCount(2);

  const before = await open();
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => (input.type === "discussion.reopen" ? { status: "rejected", reason: "unknown-discussion" } : original(event, input)));
  });
  await reader.getByRole("button", { name: "Reopen Receipts by email" }).click();
  await expect(reader.getByRole("alert")).toContainText("could not be reopened");
  await expect(reader.getByRole("button", { name: "Reopen Receipts by email" })).toBeEnabled();
  expect(await open()).toEqual(before);
  await page.keyboard.press("Escape");
  await octave.quit();
});
