import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { emptyBrief, type Brief, type OctaveBridge, type Outcome } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { createRepository, git } from "../../packages/core/test/support/repository.ts";
import { expectPrimary, expectWaiting } from "../support/button-colors.ts";
import { addRepositories, approveShown, openHandoff } from "../support/handoff.ts";
import { holdLaunches } from "../support/held-launches.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { choose, field, modelPicker } from "../support/select.ts";

type Window = { octave: OctaveBridge };
const { diagnostics, octave: projectId } = fixtureIds;
const workspace = ({ page }: Instance) => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (place: Locator, name: string | RegExp) => place.getByRole("button", { name, exact: true });
const modal = ({ page }: Instance) => page.getByRole("dialog", { name: "Handoff", exact: true });
const notice = (octave: Instance) => modal(octave).getByRole("region", { name: "Mockup inclusion" });
const place = (octave: Instance) => modal(octave).getByRole("region", { name: "Destination" });
const start = (octave: Instance) => modal(octave).locator("footer .primary");
const reason = (octave: Instance) => modal(octave).locator("footer .problem:not(:empty)");
const revisions = async (octave: Instance) => (await workspace(octave)).briefWork.revisions;

const experiment: Outcome = {
  id: "trial", type: "experiment", title: "Compare three ways to keep a draft while the network comes and goes", requires: [], mockups: [],
  document: "## Question\n\nWhich way keeps a draft when the network drops in the middle of a sentence, and what does each one cost at the start?\n\n## Objective\n\nRun all three ways on the same device with two drafts at once, and compare them on evidence instead of documentation.\n\n## Judging criteria\n\n- No letter is lost after a restart.\n- Two drafts never mix.\n- The start takes less than a second.\n- The setup is described in steps.",
};
const editor: Outcome = { id: "editor", title: "Keep a draft while switching conversations", requires: [], mockups: [], document: "People who switch conversations find their unsent text again.\n\n## Acceptance checks\n- [ ] Return to a conversation and find the text.\n- [ ] Two conversations keep their own text." };
const single = { ...emptyBrief, goal: "The session list keeps its filter after a session is closed, so someone who cleans up does not have to filter again.", acceptanceChecks: "Closing one or several sessions leaves the filter as it was.\nAn empty result offers to clear the filter.", ruledOut: "Saving filters across restarts, because nobody asked for it." };

async function resize(octave: Instance, width: number, height: number) {
  await octave.app.evaluate(({ BrowserWindow }, [width, height]) => {
    const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen())!;
    window.setMinimumSize(1, 1);
    window.setContentSize(width, height);
  }, [width, height] as const);
  await expect.poll(() => octave.page.evaluate("innerWidth")).toBe(width);
}

async function shot(octave: Instance, name: string) {
  mkdirSync("test-reports/screenshots", { recursive: true });
  await octave.page.mouse.move(2, 2);
  await octave.page.screenshot({ path: `test-reports/screenshots/handoff-${name}.png`, animations: "disabled", scale: "css" });
}

/** The same in a window where the settings still fit into one line, and in a narrow one. */
async function bothSizes(octave: Instance, name: string) {
  await resize(octave, 1000, 800);
  await shot(octave, name);
  await resize(octave, 460, 800);
  expect(await modal(octave).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(octave, `${name}-narrow`);
  await resize(octave, 1000, 800);
}

async function save(octave: Instance, brief: Partial<Brief>) {
  const result = await octave.page.evaluate(async ([id, next]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const saved = (await bridge.getWorkspace()).briefs[id];
    return bridge.saveBrief(id, { ...next, agentVersion: saved?.agentVersion ?? 0 } as Brief);
  }, [diagnostics, { ...emptyBrief, ...brief }] as const);
  expect(result.status).toBe("accepted");
}

/** A project with these repositories, each with the branches main and feature/editor. */
async function open(lab: Lab, profile: string, names = ["shop"]) {
  const octave = await lab.open(profile);
  const paths = names.map((name) => join(lab.root, name));
  await addRepositories(octave, projectId, paths);
  for (const path of paths) git(path, "branch", "feature/editor");
  return { octave, paths };
}

/** A window knows its own edits, but not those that go past it. */
async function show(octave: Instance) {
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
}

async function openSingle(octave: Instance, brief: Partial<Brief> = single) {
  await save(octave, brief);
  await show(octave);
  await openHandoff(octave.page);
}

async function close(octave: Instance) {
  await octave.page.keyboard.press("Escape");
  await expect(modal(octave)).toHaveCount(0);
}

async function openPlanned(octave: Instance, { title }: Outcome) {
  const { page } = octave;
  const lanes = page.getByLabel("Dependency lanes", { exact: true });
  if (!(await lanes.isVisible())) await page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true }).click();
  await lanes.getByRole("button", { name: title }).click();
  await page.getByRole("button", { name: "Review handoff", exact: true }).click();
  await expect(modal(octave)).toBeVisible();
}

const addMockup = (octave: Instance, title: string) => octave.page.evaluate(async ([discussionId, title]) => {
  const { designs, getWorkspace } = (globalThis as unknown as Window).octave;
  await designs.add({ revisionId: title.replaceAll(" ", "-"), discussionId, title, html: `<style>body{padding:40px;font:24px system-ui}</style><h1>${title}</h1>`, source: { kind: "paste" }, place: { type: "separate" } });
  return (await getWorkspace()).designs.revisions.find((revision) => revision.title === title)!.directionId;
}, [diagnostics, title] as const);

/** Everything in the line of the start button has one center. */
const lines = async (octave: Instance) => new Set((await modal(octave).locator("footer .bar button:visible").evaluateAll((all) => all.map((each) => {
  const { y, height } = each.getBoundingClientRect();
  return Math.round(y + height / 2);
})))).size;

test("a single brief, a brief of a plan and an experiment open the same modal and are approved only with the start", async ({ lab }) => {
  const { octave } = await open(lab, "handoff-kinds");
  const { page } = octave;
  const shape = () => modal(octave).evaluate((element) => ({
    parts: [...element.children].map((part) => part.localName + "." + part.className).filter((name) => !name.startsWith("button")),
    width: element.offsetWidth,
    settings: [...element.querySelectorAll("footer .select")].map((part) => part.getAttribute("aria-label")!.split(":")[0]),
  }));

  await openSingle(octave);
  await resize(octave, 1000, 800);
  await expect(start(octave)).toHaveText(/^Approve & start/);
  await expect(start(octave)).toBeEnabled();
  await expect(modal(octave).locator(".kind")).toHaveText("Implementation");
  await expect(place(octave)).toContainText("shop");
  await expect(field(place(octave), "Start from")).toHaveText("main");
  await expect(field(place(octave), "Merge into")).toHaveText("main");
  await expect(place(octave)).toContainText("Your checkout of shop stays as it is.");
  await expect(notice(octave)).toHaveCount(0);
  const usual = await shape();
  expect(usual.width).toBe(660);
  expect(usual.settings).toEqual(["Implementation model", "Thinking", "Project permissions", "Runner"].filter((name) => usual.settings.includes(name)));
  expect(await lines(octave)).toBe(1);
  await expectPrimary(start(octave), (state) => shot(octave, `start-${state}`));
  await bothSizes(octave, "single");
  await close(octave);

  const repositoryId = (await workspace(octave)).repositories[0]!.id;
  await save(octave, { plan: { branch: "feature/editor", destination: { kind: "existing", repositoryId }, outcomes: [experiment, editor] } });
  await show(octave);

  await test.step("a brief of a plan keeps the shared branch", async () => {
    await openPlanned(octave, editor);
    await expect(start(octave)).toHaveText(/^Approve & start/);
    await expect(start(octave)).toBeEnabled();
    expect(await shape()).toEqual(usual);
    await expect(modal(octave).locator(".kind")).toHaveText("Implementation");
    await expect(place(octave)).toContainText("feature/editorStarts here and merges back");
    await expect(place(octave).getByRole("combobox")).toHaveCount(0);
    await bothSizes(octave, "planned");
    await close(octave);
  });

  await test.step("an experiment says so, and its whole text is formatted and in reach", async () => {
    await openPlanned(octave, experiment);
    await expect(start(octave)).toBeEnabled();
    expect(await shape()).toEqual(usual);
    await expect(modal(octave).locator(".kind")).toHaveText("Experiment");
    for (const name of ["Question", "Objective", "Judging criteria"]) await expect(modal(octave).getByRole("heading", { name, exact: true })).toHaveCount(1);
    await expect(modal(octave).getByRole("heading", { name: "Goal" })).toHaveCount(0);
    await expect(modal(octave).locator("article li")).toHaveCount(4);
    await bothSizes(octave, "experiment");
    const last = modal(octave).getByText("The setup is described in steps.");
    await modal(octave).locator("article").focus();
    await page.keyboard.press("End");
    await expect(last).toBeInViewport({ ratio: 1 });
  });
  expect(await revisions(octave)).toHaveLength(0);

  await test.step("a start that fails keeps the choices and the approval", async () => {
    const launches = await holdLaunches(octave);
    await choose(modal(octave), "Project permissions", { value: "auto" });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectWaiting(start(octave));
    await shot(octave, "starting");
    await page.keyboard.press("ControlOrMeta+Enter");
    await start(octave).click({ force: true });
    expect(await launches.asked()).toBe(1);
    await page.keyboard.press("Escape");
    await launches.fail();
    await expect(modal(octave).getByRole("alert")).toHaveText("Nothing was started. Try again.");
    await expect(start(octave)).toHaveText(/^Start experiment/);
    await expect(modal(octave).getByText("Ready 1", { exact: true })).toBeVisible();
    await expect(field(modal(octave), "Project permissions")).toHaveText("Auto");
    await shot(octave, "failed");
    await start(octave).click();
    await expect.poll(launches.asked).toBe(2);
    await launches.fail();
    await expect(start(octave)).toBeEnabled();
    expect(await revisions(octave)).toHaveLength(1);
    // Opened again, it still knows that nothing changed.
    await close(octave);
    await openPlanned(octave, experiment);
    await expect(start(octave)).toHaveText(/^Start experiment/);
    await launches.release();
    await expect(start(octave)).toBeEnabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(modal(octave)).toHaveCount(0);
    const { implementations } = await workspace(octave);
    expect(implementations).toHaveLength(1);
    expect(implementations[0]!.scope.experiment).toBeTruthy();
    expect(implementations[0]!.targetRef).toBe("refs/heads/feature/editor");
    expect(await revisions(octave)).toHaveLength(1);
  });
});

test("what is missing is chosen in the same modal, and the other choices stay", async ({ lab }) => {
  const { octave, paths } = await open(lab, "handoff-missing", ["shop", "shop-docs"]);
  const { page } = octave;
  await page.evaluate(() => (globalThis as unknown as Window).octave.addRunner("data-box", "sample"));
  await openSingle(octave);
  await resize(octave, 1000, 800);

  await expect(reason(octave)).toHaveText("Choose a repository.");
  await expect(start(octave)).toBeDisabled();
  await expect(start(octave)).toHaveAccessibleDescription("Choose a repository.");
  await expect(field(place(octave), "Repository")).toHaveClass(/missing/);
  await bothSizes(octave, "no-repository");
  await choose(modal(octave), "Runner", "data-box");
  await choose(modal(octave), "Project permissions", { value: "auto" });
  await choose(modal(octave), "Repository", { value: (await workspace(octave)).repositories.find(({ name }) => name === "shop")!.id });
  await expect(start(octave)).toBeEnabled();
  await expect(field(modal(octave), "Runner")).toContainText("data-box");
  await expect(field(modal(octave), "Project permissions")).toHaveText("Auto");

  await test.step("a branch that goes away", async () => {
    await choose(modal(octave), "Start from", "feature/editor");
    await choose(modal(octave), "Merge into", "main");
    git(paths[0]!, "branch", "-m", "feature/editor", "feature/later");
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
    await expect(reason(octave)).toHaveText("The local branch feature/editor is no longer available. Choose where to start.");
    await expect(field(place(octave), "Start from")).toHaveClass(/missing/);
    await expect(start(octave)).toBeDisabled();
    await bothSizes(octave, "no-branch");
    await choose(modal(octave), "Start from", "feature/later");
    await expect(field(place(octave), "Merge into")).toHaveText("main");
    await expect(field(modal(octave), "Runner")).toContainText("data-box");
    await expect(start(octave)).toBeEnabled();
  });
  expect(await revisions(octave)).toHaveLength(0);
  await expect(page.getByRole("dialog")).toHaveCount(1);

  await test.step("no model", async () => {
    await close(octave);
    await page.evaluate(async (id) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.saveDefaultAgent(null);
      await bridge.chooseAgent(id, { backendId: "gone", modelId: null, thinkingId: null });
    }, diagnostics);
    await show(octave);
    await openHandoff(page);
    await choose(modal(octave), "Repository", { value: (await workspace(octave)).repositories.find(({ name }) => name === "shop")!.id });
    await expect(field(modal(octave), "Implementation model")).toHaveClass(/missing/);
    await expect(reason(octave)).toHaveText(/Choose/);
    await expect(start(octave)).toBeDisabled();
    await expect(field(place(octave), "Merge into")).toHaveText("main");
    await shot(octave, "no-model");
    await field(modal(octave), "Implementation model").click();
    await modelPicker(page, "Implementation model").locator(".model:enabled:visible").first().click();
    await expect(start(octave)).toBeEnabled();
  });
});

test("a project without a repository gets one in the modal, and an unusable one can be replaced", async ({ lab }) => {
  const { octave, paths } = await open(lab, "handoff-first", []);
  expect(paths).toHaveLength(0);
  const { page } = octave;
  await openSingle(octave);
  await resize(octave, 1000, 800);
  await expect(reason(octave)).toHaveText("Choose a repository.");
  await expect(start(octave)).toBeDisabled();
  await shot(octave, "first-repository");
  const pick = (folder: string) => octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, folder);
  const shop = createRepository(join(lab.root, "shop"), { "README.md": "# Shop\n" });
  await pick(shop);
  await button(modal(octave), "Choose repository…").click();
  await expect(start(octave)).toBeEnabled();
  await expect(place(octave)).toContainText("shop");
  await expect(field(place(octave), "Start from")).toHaveText("main");

  const { renameSync } = await import("node:fs");
  renameSync(shop, `${shop}-moved`);
  await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
  await expect(start(octave)).toBeDisabled();
  await expect(reason(octave)).not.toBeEmpty();
  await shot(octave, "unusable-repository");
  await pick(createRepository(join(lab.root, "orchard"), { "README.md": "# Orchard\n" }));
  await button(modal(octave), "Choose another…").click();
  await expect(field(place(octave), "Repository")).toHaveText("orchard");
  await expect(start(octave)).toBeEnabled();
  expect((await workspace(octave)).repositories.filter((repository) => repository.projectId === projectId)).toHaveLength(2);
});

test("a shared branch that cannot be used is explained, and no other one is offered", async ({ lab }) => {
  const { octave, paths } = await open(lab, "handoff-shared");
  const repositoryId = (await workspace(octave)).repositories[0]!.id;
  await save(octave, { plan: { branch: "feature/editor", destination: { kind: "existing", repositoryId }, outcomes: [editor] } });
  git(paths[0]!, "branch", "-D", "feature/editor");
  await show(octave);
  await openPlanned(octave, editor);
  await resize(octave, 1000, 800);
  await expect(reason(octave)).toHaveText("The local branch feature/editor is not available.");
  await expect(start(octave)).toBeDisabled();
  await expect(place(octave).getByRole("combobox")).toHaveCount(0);
  await expect(place(octave).getByRole("button")).toHaveCount(0);
  await shot(octave, "shared-branch-missing");
});

test("every kind of brief shows which mockups go along, and one can be approved before the start", async ({ lab }) => {
  const { octave } = await open(lab, "handoff-mockups");
  const { page } = octave;
  const table = await addMockup(octave, "Price table");
  const cards = await addMockup(octave, "Price cards");
  await addMockup(octave, "Something else");
  const linked = { ...editor, mockups: [table, cards] };
  const trial = { ...experiment, mockups: [table] };
  await save(octave, { plan: { branch: "main", outcomes: [trial, linked] } });
  await show(octave);

  await openPlanned(octave, linked);
  await resize(octave, 1000, 800);
  await expect(notice(octave)).toContainText("A1 and B1 aren’t approved and won’t be sent");
  await expect(notice(octave)).not.toContainText("Something else");
  await expect(start(octave)).toHaveText(/^Start with brief only/);
  await expect(start(octave)).toBeEnabled();
  expect(await lines(octave)).toBe(1);
  await bothSizes(octave, "mockups-none");

  await test.step("a failed approval says so", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      const shared = globalThis as any;
      shared.approvals = { asked: 0 };
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", async (event, input) => {
        if (input.type !== "design.approve") return original(event, input);
        shared.approvals.asked += 1;
        if (shared.approvals.asked === 1) throw new Error("Failed");
        if (shared.approvals.asked === 2) await new Promise((resolve) => { shared.approvals.go = resolve; });
        return original(event, input);
      });
    });
    await button(notice(octave), "Approve A1").click();
    await expect(notice(octave).getByRole("alert")).toHaveText("The approval was not saved. Try again.");
  });

  await test.step("nothing starts while an approval is being saved", async () => {
    await button(notice(octave), "Approve A1").click();
    await expect(start(octave)).toBeDisabled();
    await expect(reason(octave)).toHaveText("Saving the mockup approval…");
    await shot(octave, "mockups-saving");
    await octave.app.evaluate(() => (globalThis as any).approvals.go());
    await expect(notice(octave)).toContainText("A1 will be included, but B1 won’t be sent");
    await expect(start(octave)).toHaveText(/^Approve & start/);
    await bothSizes(octave, "mockups-some");
    await button(notice(octave), "Undo approval").click();
    await expect(notice(octave)).toContainText("A1 and B1 aren’t approved");
    await button(notice(octave), "Approve A1").click();
    await button(notice(octave), "Approve B1").click();
    await expect(notice(octave)).toContainText("A1 and B1 will be included");
  });

  await test.step("the notice stays while the brief scrolls, and a preview is one click away", async () => {
    await modal(octave).locator("article").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(notice(octave)).toBeInViewport({ ratio: 1 });
    await button(notice(octave), "Preview A1").click();
    await expect(page.frameLocator('iframe[title="Preview of A1"]').getByRole("heading")).toHaveText("Price table");
    await page.keyboard.press("ControlOrMeta+Enter");
    await shot(octave, "mockup-preview");
    await button(page.getByRole("dialog", { name: "A1 preview" }), "Close").click();
    expect(await revisions(octave)).toHaveLength(0);
  });

  const launches = await holdLaunches(octave);
  await start(octave).click();
  await expect.poll(launches.asked).toBe(1);
  await launches.fail();
  await expect(start(octave)).toHaveText(/^Start implementation/);
  const [first] = await revisions(octave);
  expect(first!.artifacts.filter(({ kind }) => kind === "design").map(({ label }) => label)).toEqual(["A1", "B1"]);
  await close(octave);

  await test.step("one that was approved before is only named", async () => {
    await openPlanned(octave, trial);
    await expect(notice(octave)).toContainText("A1 Price table Approved");
    await expect(notice(octave)).not.toContainText("B1");
    await expect(notice(octave).getByRole("button")).toHaveText(["Preview"]);
    await expect(start(octave)).toHaveText(/^Approve & start/);
    await bothSizes(octave, "mockups-approved");
  });
});

test("nobody approves a text that changed while the modal was open", async ({ lab }) => {
  const { octave } = await open(lab, "handoff-changed");
  const { page } = octave;
  await save(octave, { plan: { branch: "main", outcomes: [editor] } });
  await show(octave);
  await openPlanned(octave, editor);
  await resize(octave, 1000, 800);
  await expect(start(octave)).toBeEnabled();
  const change = (document: string) => save(octave, { plan: { branch: "main", outcomes: [{ ...editor, document }] } });
  await change(`${editor.document}\n- [ ] A third check that nobody has seen.`);
  await expect(modal(octave)).toContainText("A third check that nobody has seen.");
  await expect(start(octave)).toBeDisabled();
  await expect(start(octave)).toHaveAccessibleDescription(/The brief changed while this was open\. Check the new text/);
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await revisions(octave)).toHaveLength(0);
  await shot(octave, "changed");
  await button(modal(octave), "I checked it").click();
  await expect(start(octave)).toBeEnabled();

  await test.step("a new open question can be parked", async () => {
    await change(`${editor.document}\n\n## Open questions\n- How long is a draft kept?`);
    await expect(modal(octave)).toContainText("1 open question blocks approval.");
    await expect(start(octave)).toBeDisabled();
    await button(modal(octave), "Park for later").click();
    await expect(modal(octave)).not.toContainText("blocks approval");
    // The change itself was not confirmed yet.
    await button(modal(octave), "I checked it").click();
    await expect(start(octave)).toBeEnabled();
  });

  await test.step("a brief that was removed says so", async () => {
    await save(octave, { plan: { branch: "main", outcomes: [experiment] } });
    await expect(reason(octave)).toHaveText("This brief is no longer part of the plan.");
    await expect(start(octave)).toBeDisabled();
    await expect(modal(octave)).toContainText(editor.title);
  });
});

test("an approved version of the history starts as it was approved, and not again", async ({ lab }) => {
  const { octave } = await open(lab, "handoff-history");
  const { page } = octave;
  const openHistory = async () => {
    await button(page.locator("body"), "Discussion menu").click();
    await button(page.locator("body"), "Decisions & brief history").click();
  };
  await save(octave, single);
  await show(octave);
  await openHistory();
  await approveShown(page, diagnostics);
  await close(octave);
  await save(octave, { ...single, goal: "Something newer that nobody approved." });
  await show(octave);
  await openHistory();
  await button(modal(octave), "Ready").click();
  await button(modal(octave), "Review handoff").click();

  const handoff = page.locator(".handoff-modal");
  await expect(handoff).toBeVisible();
  // The history fades out below it.
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(handoff).toContainText("The session list keeps its filter");
  await expect(handoff).not.toContainText("Something newer");
  await expect(handoff.getByText("Ready 1", { exact: true })).toBeVisible();
  await expect(start(octave)).toHaveText(/^Start implementation/);
  await expect(start(octave)).toBeEnabled();
  await resize(octave, 1000, 800);
  await shot(octave, "approved-version");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await workspace(octave)).implementations.map(({ scope }) => scope.markdown.includes("keeps its filter"))).toEqual([true]);
  expect(await revisions(octave)).toHaveLength(1);
  // The newer words are a brief of their own, and wait for their start.
  expect((await workspace(octave)).briefs[diagnostics]!.plan!.outcomes.map(({ document }) => document.split("\n")[0])).toEqual([single.goal, "Something newer that nobody approved."]);
});

test("long names get shorter before the line of the start button wraps", async ({ lab }) => {
  const { octave } = await open(lab, "handoff-long");
  const { page } = octave;
  const runner = "Machine for very long integration runs in the basement";
  await page.evaluate((name) => (globalThis as unknown as Window).octave.addRunner(name, "sample"), runner);
  await addMockup(octave, "Price table");
  await openSingle(octave);
  await resize(octave, 1000, 800);
  await choose(modal(octave), "Runner", runner);
  await field(modal(octave), "Implementation model").locator("span").first().evaluate((element) => { element.textContent = "Extended context preview with a very long name"; });
  await expect(start(octave)).toHaveText(/^Start with brief only/);
  await expect(start(octave)).toBeEnabled();
  expect(await lines(octave)).toBe(1);
  expect(await modal(octave).locator("footer").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(field(modal(octave), "Runner")).toHaveAttribute("title", new RegExp(`^Runner: ${runner}`));
  await bothSizes(octave, "long-names");
  await resize(octave, 760, 480);
  expect(await lines(octave)).toBe(1);
  await expect(start(octave)).toBeInViewport({ ratio: 1 });
  await shot(octave, "smallest-window");
});
