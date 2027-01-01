import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { chooseModel, field, modelPicker } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The real adapters above agents that the test plays. Whether an agent is installed and has an account is up to the test. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const settings = (octave: Instance) => octave.page.getByRole("dialog", { name: "Settings" });
const row = (octave: Instance, agent: string) => settings(octave).getByRole("listitem").filter({ hasText: agent });
const toggle = (octave: Instance, agent: string) => settings(octave).getByRole("switch", { name: `Use ${agent}` });
const said = (octave: Instance) => settings(octave).locator(".agent-settings > p[role=status]");
const trackers = (octave: Instance) => octave.page.locator("[data-provider]").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-provider")));
const composerAgent = (octave: Instance) => field(octave.page, "Model for this discussion");
const hint = (octave: Instance) => octave.page.locator(".composer .actions > [role=status]");

async function openSettings(octave: Instance) {
  await octave.page.keyboard.press("ControlOrMeta+,");
  await expect(settings(octave)).toBeVisible();
}
async function closeSettings(octave: Instance) {
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.locator("dialog")).toHaveCount(0);
}
const checkAgain = (octave: Instance) => settings(octave).getByRole("button", { name: "Check again" }).click();

const providers = (octave: Instance, label: string) => modelPicker(octave.page, label).locator("details [role=group]").evaluateAll((groups) => groups.map((group) => group.getAttribute("aria-label")));

/** The agents in each place where a person chooses a model, and the subscriptions in the list of the composer. */
async function offered(octave: Instance) {
  const { page } = octave;
  await composerAgent(octave).click();
  const composer = await providers(octave, "Model for this discussion");
  const subscriptions = await page.getByRole("region", { name: "Subscriptions" }).getByRole("group").getByRole("heading").allTextContents();
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+n");
  await field(page, "Model").click();
  const dialog = await providers(octave, "Model");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.locator("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Octave menu" }).click();
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await field(page, "Default model").click();
  const project = await providers(octave, "Default model");
  await page.keyboard.press("Escape");
  await octave.row("Octave", "Agent diagnostics").click();
  return { composer, subscriptions, dialog, project, sidebar: await trackers(octave) };
}
const everywhere = (...agents: { id: string; name: string }[]) => {
  const names = agents.map(({ name }) => name);
  return { composer: names, subscriptions: names, dialog: names, project: names, sidebar: agents.map(({ id }) => id).toSorted().toReversed() };
};
const claude = { id: "claude-code", name: "Claude Code" };
const codex = { id: "codex", name: "Codex" };

test("a missing agent is explained, stays out of the menus and joins them after Check again", async ({ lab, agents }) => {
  agents.install("codex");
  agents.signedOut.add("claude-code");
  const octave = await lab.open("missing", { agents: agents.access });
  await octave.row("Octave", "Agent diagnostics").click();
  await openSettings(octave);
  await expect(row(octave, "Codex")).toContainText("Ready");
  await expect(row(octave, "Claude Code").locator("small")).toHaveText("Install Claude Code on this Mac, then click Check again.");
  await expect(toggle(octave, "Claude Code")).toHaveCount(0);
  await chooseModel(octave.page, "Default model", "Codex default");
  await expect(field(octave.page, "Default model")).toHaveAttribute("title", /^Default model: Codex\b/);
  await octave.screenshot("agents-one-ready");
  await closeSettings(octave);
  expect(await offered(octave)).toEqual(everywhere(codex));

  await test.step("nothing changed yet", async () => {
    await openSettings(octave);
    await checkAgain(octave);
    await expect(said(octave)).toHaveText("Checked just now. No changes found.");
    await octave.screenshot("agents-checked");
  });
  await test.step("installed, but without an account", async () => {
    agents.install("claude-code");
    await checkAgain(octave);
    await expect(row(octave, "Claude Code").locator("small")).toHaveText("Sign in to Claude Code with your subscription, then click Check again.");
    await expect(said(octave)).toHaveText("Checked just now. No changes found.");
  });
  await test.step("ready without a new start", async () => {
    agents.signedOut.delete("claude-code");
    await checkAgain(octave);
    await expect(said(octave)).toHaveText("Checked just now. Claude Code is ready to use.");
    await expect(toggle(octave, "Claude Code")).toBeChecked();
    await octave.screenshot("agents-both-ready");
    await closeSettings(octave);
    expect(await offered(octave)).toEqual(everywhere(claude, codex));
  });
  await octave.quit();
});

test("an agent that is off is gone everywhere, also after a restart and a new check, until it is on again", async ({ lab, agents }) => {
  const octave = await lab.open("off", { agents: agents.access });
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await openSettings(octave);
  await expect(toggle(octave, "Codex")).toBeChecked();
  await chooseModel(page, "Default model", "Codex default");
  await expect(field(page, "Default model")).toHaveAttribute("title", /^Default model: Codex\b/);
  await closeSettings(octave);
  await expect(composerAgent(octave)).toHaveAttribute("title", /: Codex\b/);

  await openSettings(octave);
  await toggle(octave, "Codex").focus();
  await page.keyboard.press("Space");
  await expect(said(octave)).toHaveText("Default changed to Ask each time. Existing discussions keep their agent.");
  await expect(toggle(octave, "Codex")).not.toBeChecked();
  await expect(toggle(octave, "Codex")).toBeFocused();
  await expect(row(octave, "Codex")).toContainText("Off · Hidden outside Settings");
  await expect(field(page, "Default model")).toHaveText("Ask each time");
  await octave.screenshot("agents-one-off");
  await closeSettings(octave);

  await test.step("the discussion keeps its agent, and says why nothing can be sent", async () => {
    await expect(composerAgent(octave)).toHaveAttribute("title", /: Codex\b/);
    await expect(hint(octave)).toHaveText("This agent is turned off. Turn it on in Settings → Agents, or choose another one.");
    expect((await workspace(octave)).discussions.find(({ id }) => id === fixtureIds.diagnostics)?.agent?.backendId).toBe("codex");
    await octave.screenshot("agents-off-discussion");
    // Only this discussion still names it, as the choice that it has.
    await composerAgent(octave).click();
    const list = modelPicker(page, "Model for this discussion");
    await expect(list.getByRole("group", { name: "Current model" }).getByRole("button")).toHaveText(/\(turned off\)/);
    expect(await providers(octave, "Model for this discussion")).toEqual(["Claude Code"]);
    await list.getByRole("button", { name: "Claude Code default" }).click();
    await expect(composerAgent(octave)).toHaveAttribute("title", /: Claude Code\b/);
  });
  expect(await offered(octave)).toEqual(everywhere(claude));
  await octave.quit();

  const again = await lab.open("off", { agents: agents.access });
  await again.row("Octave", "Agent diagnostics").click();
  expect(await trackers(again)).toEqual(["claude-code"]);
  await openSettings(again);
  await checkAgain(again);
  await expect(said(again)).toHaveText("Checked just now. No changes found.");
  await expect(toggle(again, "Codex")).not.toBeChecked();
  await closeSettings(again);
  expect(await offered(again)).toEqual(everywhere(claude));

  await openSettings(again);
  await toggle(again, "Codex").click();
  await expect(said(again)).toHaveText("Codex is ready to use.");
  await expect(field(again.page, "Default model")).toHaveText("Ask each time");
  await closeSettings(again);
  expect(await offered(again)).toEqual(everywhere(claude, codex));
  await again.quit();
});

test("the switches work while a check is still under way", async ({ lab, agents }) => {
  const octave = await lab.open("slow-check", { agents: agents.access });
  await openSettings(octave);
  await expect(toggle(octave, "Codex")).toBeChecked();
  await expect(toggle(octave, "Claude Code")).toBeChecked();
  await checkAgain(octave);
  await expect(said(octave)).toHaveText("Checked just now. No changes found.");
  // These never answer, so the next check stays open.
  agents.onAgent = (agent) => { agent.receive = () => {}; };
  await checkAgain(octave);
  await expect(octave.page.locator('.agent-settings li .opal[data-active="true"]').first()).toBeVisible();
  await expect(said(octave)).not.toHaveText("Checking…");
  await octave.screenshot("agent-check");
  await toggle(octave, "Codex").click();
  await expect(toggle(octave, "Codex")).not.toBeChecked();
  await expect(said(octave)).toHaveText("Existing discussions keep their agent.");
  await toggle(octave, "Codex").click();
  await expect(toggle(octave, "Codex")).toBeChecked();
  await octave.quit();
});

test("without any agent, Octave says how to turn one on and past discussions stay readable", async ({ lab, agents }) => {
  const octave = await lab.open("none", { agents: agents.access });
  const { page } = octave;
  await openSettings(octave);
  // The sample workspace starts with a sample agent, which an installed Octave never has.
  await chooseModel(page, "Default model", "Codex default");
  await expect(field(page, "Default model")).toHaveAttribute("title", /^Default model: Codex\b/);
  for (const agent of ["Codex", "Claude Code"]) {
    await toggle(octave, agent).click();
    await expect(toggle(octave, agent)).not.toBeChecked();
  }
  await closeSettings(octave);
  await openSettings(octave);
  await expect(said(octave)).toHaveText("No agent is enabled. You can still read past discussions.");
  await octave.screenshot("agents-none");
  await closeSettings(octave);
  await expect(page.getByRole("region", { name: "Subscription limits" })).toHaveCount(0);

  const how = "No agent is enabled. Turn one on in Settings → Agents.";
  await octave.row("Octave", "Agent diagnostics").click();
  await page.evaluate((id) => (globalThis as unknown as Window).octave.chooseAgent(id, { backendId: "codex", modelId: null, thinkingId: null }), fixtureIds.diagnostics);
  await expect(hint(octave)).toHaveText(how);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await composerAgent(octave).click();
  await expect(modelPicker(page, "Model for this discussion").getByText(how)).toBeVisible();
  await octave.screenshot("agents-none-composer");
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+n");
  await page.getByLabel("First message").fill("Keep this thought");
  await expect(page.getByRole("dialog", { name: "New discussion" }).getByRole("alert").filter({ hasText: how })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create with draft" })).toBeEnabled();
  await field(page, "Model").click();
  await expect(modelPicker(page, "Model").getByText(how)).toBeVisible();
  await octave.screenshot("agents-none-new-discussion");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.locator("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "New project", exact: true }).click();
  const project = page.getByRole("form", { name: "New project" });
  await expect(project.locator(".model-fields > .no-agents")).toHaveText(how);
  await field(project, "Default model").click();
  await expect(modelPicker(page, "Default model").getByRole("button")).toHaveText([/Global default · Ask each time$/, /Ask each time$/]);
  await page.keyboard.press("Escape");
  await octave.screenshot("agents-none-new-project");

  await octave.row("OES", "Passenger types").click();
  await expect(page.getByTestId("thread")).toContainText("have none?");
  await octave.quit();
});
