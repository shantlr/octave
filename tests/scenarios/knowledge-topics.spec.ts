import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { Store } from "../../packages/core/src/store.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";

const scenario = "knowledge-topics";
type Window = { octave: OctaveBridge };
const pane = ({ page }: Instance) => page.getByRole("complementary", { name: "Knowledge" });
const part = (octave: Instance, name: string) => pane(octave).getByRole("region", { name, exact: true });
const button = ({ page }: Instance, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);
const topics = ({ page }: Instance) => page.getByRole("navigation", { name: "Topics" });
const record = ({ page }: Instance, text: string | RegExp) => page.locator(".topic-detail").getByRole("listitem", { name: text });
const act = async (octave: Instance, text: string | RegExp, action: string) => {
  await record(octave, text).getByRole("button", { name: /^Actions for/ }).click();
  await octave.page.getByRole("button", { name: action, exact: true }).filter({ visible: true }).click();
};
const preview = ({ page }: Instance, text: string) => page.evaluate(async ([id, message]) => {
  const loaded = await (globalThis as unknown as Window).octave.memory.preview(id, message, null);
  if (loaded.status !== "loaded") throw new Error(loaded.reason);
  return { texts: loaded.preview.used.map(({ item }) => item.text), context: loaded.preview.context };
}, [fixtureIds.diagnostics, text] as const);

async function openPane(lab: Lab) {
  const octave = await lab.open("topics", { scenario });
  await resize(octave, 1340, 840);
  await octave.row("Octave", "Agent diagnostics").click();
  await button(octave, "Memory").click();
  await expect(part(octave, "From this discussion")).toBeVisible();
  return octave;
}

/** Work that came from the earlier discussions, written while Octave is closed: one was merged, and one was dropped. */
async function openTab(lab: Lab) {
  const first = await lab.open("topics-tab", { scenario });
  await first.quit();
  const path = join(first.launch.profile.root, "data", "octave.db");
  const store = new Store(path);
  for (const id of ["exports", "print"]) store.addDiscussion({ id: `built-${id}`, title: `Build ${id}`, isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: "2026-01-20T10:00:00.000Z", agent: null });
  store.close();
  const database = new DatabaseSync(path);
  database.prepare("INSERT INTO project_repositories(id, project_id, path, position) VALUES ('shop', ?, 'shop', 1)").run(fixtureIds.octave);
  const event = (id: string, kind: string, witness: string, detail: object) => database.prepare("INSERT INTO memory_lifecycle_events(implementation_id, key, kind, witness, detail, at) VALUES (?, ?, ?, ?, ?, '2026-01-20T10:00:00Z')").run(`work-${id}`, `${kind}-${id}`, kind, witness, JSON.stringify(detail));
  for (const id of ["exports", "print"]) {
    const planning = `discussion-${id}`;
    database.prepare("INSERT INTO brief_revisions(id, discussion_id, number, title, markdown, evidence, decisions, artifacts, approved_at) VALUES (?, ?, 1, ?, '# Brief', '[]', '[]', '[]', '2026-01-20T10:00:00Z')").run(`brief-${id}`, planning, id);
    database.prepare(`INSERT INTO implementations(id, launch_id, request, discussion_id, planning_discussion_id, repository_id, revision_id, scope, base_ref, agent, created_at, base, status, setup_state)
      VALUES (?, ?, '{}', ?, ?, 'shop', ?, ?, 'refs/heads/main', '{"backendId":"sample","modelId":null,"thinkingId":null}', '2026-01-20T10:00:00Z', 'abc', 'started', 'none')`)
      .run(`work-${id}`, `launch-${id}`, `built-${id}`, planning, `brief-${id}`, JSON.stringify({ type: "brief", revisionId: `brief-${id}`, number: 1, title: id, markdown: "# Brief" }));
  }
  event("exports", "merged", "git", { source: "a", targetRef: "refs/heads/main", target: "b", before: "c" });
  event("print", "dropped", "person", {});
  database.close();
  const octave = await lab.open("topics-tab", { scenario });
  await resize(octave, 1340, 840);
  await button(octave, "Octave").click();
  await button(octave, "Knowledge").click();
  await expect(topics(octave)).toBeVisible();
  return octave;
}

test("the pane says what goes along and why, and a big topic only brings its best matches", async ({ lab }) => {
  const octave = await openPane(lab);
  await test.step("rules are folded, and a message without a topic adds nothing", async () => {
    await octave.message.fill("ok, go on");
    await expect(part(octave, "Rules")).toContainText("Rules3");
    await part(octave, "Rules").getByRole("button").first().click();
    await expect(part(octave, "Rules").getByRole("listitem")).toHaveText([/Every action has a key/, /Never tell states apart/, /Write sizes in megabytes.*All projects/].toReversed());
    await expect(part(octave, "From this discussion").getByRole("listitem")).toHaveCount(2);
    await expect(pane(octave)).toContainText("Your message names no other topic");
    await octave.screenshot("topics-01-nothing-named");
    await part(octave, "Rules").getByRole("button").first().click();
  });

  await test.step("a small topic goes along whole, with its open problem", async () => {
    await octave.message.fill("Can the print view show a date?");
    await expect(part(octave, "Print view")).toContainText("3 of 3 in full");
    await expect(part(octave, "Print view").getByRole("listitem", { name: /^Long code lines/ })).toContainText(/Open problem from \w+ \d+, may be solved by now/);
    await octave.screenshot("topics-02-small");
  });

  await test.step("a big one brings the best matches first, and titles for the rest", async () => {
    await octave.message.fill("Should the export go on with the last file after a restart?");
    const found = part(octave, "Export").getByRole("listitem");
    await expect(found.first()).toContainText("An export that was cut off goes on from the last finished file after a restart.");
    await expect(found.first()).toContainText(/Matches .*restart/);
    expect(await found.count()).toBeLessThanOrEqual(6);
    await expect(part(octave, "Also decided about Export")).toContainText("The agent gets these titles and opens what it needs.");
    await octave.screenshot("topics-03-big");
    const { context } = await preview(octave, "Should the export go on with the last file after a restart?");
    expect(context).toContain('"title":"Faster exports"');
  });

  await test.step("a mention brings only titles, and the person can send the rest in full", async () => {
    await octave.message.fill("Run it in the export");
    await expect(part(octave, "Export")).toContainText("list only");
    const more = part(octave, "Also decided about Export");
    await more.getByRole("button", { name: /^Export of diagnostics/ }).click();
    await expect(more.getByRole("listitem")).toHaveCount(5);
    await octave.screenshot("topics-04-list-only");
    await more.getByRole("button", { name: "Send these in full" }).click();
    await expect(part(octave, "Export")).toContainText("5 of 9 in full");
    await expect(pane(octave).getByRole("status")).toContainText("These go out in full with your message.");
    expect((await preview(octave, "Run it in the export")).context).toContain("Cancelling asks first");
    await octave.screenshot("topics-05-in-full");
    await pane(octave).getByRole("status").getByRole("button", { name: "Undo" }).click();
    await expect(part(octave, "Export")).toContainText("list only");
  });

  await test.step("what is left out here moves to the other list, and Escape first closes the menu", async () => {
    await octave.message.fill("Can the print view show a date?");
    const margin = pane(octave).getByRole("listitem", { name: /^Pages have a margin/ });
    await margin.getByRole("button", { name: /^Actions for/ }).click();
    await octave.screenshot("topics-06-menu");
    await octave.page.keyboard.press("Escape");
    await expect(pane(octave)).toBeVisible();
    await margin.getByRole("button", { name: /^Actions for/ }).click();
    await octave.page.getByRole("button", { name: "Show your words" }).filter({ visible: true }).click();
    await expect(margin.locator("blockquote")).toHaveText("2cm");
    await margin.getByRole("button", { name: /^Actions for/ }).click();
    await octave.page.getByRole("button", { name: "Leave out here" }).filter({ visible: true }).click();
    await expect(part(octave, "Print view")).toContainText("2 of 2 in full");
    await button(octave, "Not sent").click();
    await expect(part(octave, "Left out here").getByRole("listitem")).toHaveCount(1);
    await expect(part(octave, "Replaced or undecided").getByRole("listitem", { name: /^Print two pages/ })).toContainText("Not settled · Print view");
    await octave.screenshot("topics-07-not-sent");
    await button(octave, "For the next reply").click();
  });

  await test.step("it leads to the whole topic on the page of the project", async () => {
    await button(octave, "Show all of Print view").click();
    await expect(octave.page.getByRole("heading", { name: "Print view" })).toBeVisible();
    await expect(topics(octave).getByRole("button", { name: /^Print view/ })).toHaveAttribute("aria-current", "true");
  });
  await octave.quit();
});

test("the page of a project sorts by topic, and a move, a correction and a new rule can be taken back", async ({ lab }) => {
  const octave = await openTab(lab);
  const { page } = octave;
  const status = page.getByRole("status").filter({ hasText: /\./ });
  const undo = status.getByRole("button", { name: "Undo" });

  await test.step("rules first, and each topic with what became of its work", async () => {
    await expect(page.getByRole("heading", { name: /^Rules/ })).toContainText("3");
    await expect(record(octave, /^Every action has a key/)).toContainText("Print view · ");
    await expect(record(octave, /^Every action has a key/)).toContainText("Added automatically");
    await expect(topics(octave).getByRole("button")).toHaveText(["Rules3", "Export9", "Log list2", "Print view3"]);
    await expect(topics(octave).getByRole("heading", { name: "Only earlier decisions" })).toHaveCSS("font-size", "12px");
    await octave.screenshot("knowledge-tab-01-rules");
    await topics(octave).getByRole("button", { name: /^Export/ }).click();
    const section = (name: string) => page.getByRole("region", { name, exact: true });
    await expect(section("Current work").getByRole("listitem")).toHaveCount(3);
    await expect(section("Open problems").getByRole("listitem")).toHaveCount(1);
    await expect(section("Earlier decisions").getByRole("listitem")).toHaveCount(5);
    await expect(page.locator(".topic-detail")).toContainText("the six records that fit your message best");
    await octave.screenshot("knowledge-tab-02-topic");
    await topics(octave).getByRole("button", { name: /^Print view/ }).click();
    await expect(section("Dropped").getByRole("listitem")).toHaveCount(2);
    await expect(section("Open problems").getByRole("listitem")).toHaveCount(1);
    await expect(page.locator(".topic-detail")).toContainText("agents get this open problem in full");
    await octave.screenshot("knowledge-tab-03-dropped");
    expect((await preview(octave, "Look at the print view")).context).not.toContain("margin of two");
  });

  await test.step("a record goes where the person puts it, and back", async () => {
    await record(octave, /^Pages have a margin/).getByRole("button", { name: /^Actions for/ }).click();
    await octave.screenshot("knowledge-tab-04-menu");
    await button(octave, "Move to Rules").filter({ visible: true }).click();
    await expect(status).toContainText("Moved to Rules. Octave won't move it again.");
    await expect(record(octave, /^Pages have a margin/)).toContainText("Moved by you");
    expect((await preview(octave, "Hello")).texts).toContain("Pages have a margin of two centimeters.");
    await octave.screenshot("knowledge-tab-05-moved");
    // While it waits, its words stay readable on the dark notice.
    await undo.evaluate((button) => button.setAttribute("data-lit", "true"));
    await expect(undo).toHaveCSS("color", "rgb(207, 198, 255)");
    await undo.evaluate((button) => button.removeAttribute("data-lit"));
    await undo.click();
    await expect(record(octave, /^Pages have a margin/)).toHaveCount(0);
    expect((await preview(octave, "Hello")).texts).not.toContain("Pages have a margin of two centimeters.");
  });

  await test.step("the words behind it, a correction and a removal", async () => {
    await topics(octave).getByRole("button", { name: /^Log list/ }).click();
    const wrap = record(octave, /^Long log lines/);
    await wrap.getByRole("button", { name: "Your words" }).click();
    await expect(wrap.locator("blockquote")).toHaveText("wrap them");
    await act(octave, /^Long log lines/, "Correct…");
    const field = page.getByRole("textbox", { name: "Correction" });
    await expect(field).toBeFocused();
    await octave.screenshot("knowledge-tab-06-correct");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(wrap.getByRole("button", { name: /^Actions for/ })).toBeFocused();
    await act(octave, /^Long log lines/, "Correct…");
    await field.fill("Long log lines are cut, with a button for the rest.");
    await field.press("ControlOrMeta+Enter");
    await expect(record(octave, /^Long log lines are cut/)).toBeVisible();
    await undo.click();
    await expect(record(octave, /^Long log lines wrap/)).toBeVisible();
    await act(octave, /^Long log lines/, "Remove");
    await expect(status).toContainText("Removed. Agents no longer get it.");
    await expect(record(octave, /^Long log lines/)).toHaveCount(0);
    await undo.click();
    await expect(record(octave, /^Long log lines wrap/)).toBeVisible();
  });

  await test.step("a rule of the person, with the usual keys", async () => {
    await topics(octave).getByRole("button", { name: /^Rules/ }).click();
    await button(octave, "Add rule").click();
    await page.getByRole("textbox", { name: "New rule" }).fill("Say what a button does, not how.");
    await octave.screenshot("knowledge-tab-07-add");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(record(octave, /^Say what a button/)).toBeVisible();
    await expect(record(octave, /^Say what a button/)).not.toContainText("Added automatically");
    await expect(status).toContainText("Rule added.");
  });

  await test.step("the search has a key, looks everywhere and Escape clears it", async () => {
    await page.keyboard.press("ControlOrMeta+f");
    const search = page.getByRole("searchbox", { name: "Search knowledge" });
    await expect(search).toBeFocused();
    await search.fill("margin");
    await expect(topics(octave).getByRole("button")).toHaveText(["Print view1"]);
    await expect(record(octave, /^Pages have a margin/)).toBeVisible();
    await octave.screenshot("knowledge-tab-08-search");
    await search.fill("nothing like it");
    await expect(page.locator(".topic-detail")).toContainText("Nothing matches “nothing like it”.");
    await page.keyboard.press("Escape");
    await expect(search).toHaveValue("");
    await expect(topics(octave).getByRole("button")).toHaveCount(4);
  });

  await test.step("a narrow window", async () => {
    await topics(octave).getByRole("button", { name: /^Export/ }).click();
    await resize(octave, 760, 640);
    for (const box of [".project-page", ".topic-list", ".topic-detail"]) await expect.poll(() => page.locator(box).evaluate((element) => element.scrollWidth <= element.clientWidth + 1), box).toBe(true);
    await octave.screenshot("knowledge-tab-09-narrow");
  });
  await octave.quit();
});
