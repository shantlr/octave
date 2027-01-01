import { join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { git } from "../../packages/core/test/support/repository.ts";
import { createShop, implementAlone } from "../support/implementers.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { field } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** A real repository and the real adapters, above agents that play themselves. No model, network or credential. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.onAgent = (agent) => implementAlone(agent, 300);
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const button = ({ page }: Instance, name: string) => page.getByRole("button", { name, exact: true });
const pane = ({ page }: Instance) => page.getByRole("complementary", { name: "Knowledge" });
const status = (octave: Instance) => pane(octave).getByRole("listitem", { name: /^Implementation of the quick fix/ });

test("the Knowledge pane follows a quick fix from its commit to a merge and its revert, and the person drops it", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const root = createShop(join(lab.root, "shop"));
  const octave = await lab.open("evidence", { agents: agents.access });
  const { page } = octave;
  if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await page.evaluate(async ([projectId, discussionId, agent, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(discussionId, agent);
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
  }, [fixtureIds.octave, fixtureIds.diagnostics, claudeCode, root] as const);
  await expect.poll(async () => (await page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace())).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.row("Octave", "Agent diagnostics").click();
  const mine = () => [git(root, "status", "--porcelain"), git(root, "diff")];
  const before = mine();

  await test.step("the agent commits", async () => {
    await button(octave, "Discussion menu").click();
    await button(octave, "Quick fix…").click();
    await page.getByRole("dialog", { name: "Quick fix" }).getByRole("textbox", { name: "Goal" }).fill("Add a currency");
    await expect(field(page, "Start from")).toContainText("main · ");
    await button(octave, "Start").click();
    await octave.permission.getByRole("button", { name: "Allow once" }).click();
    await expect(octave.reply.last()).toContainText("It is committed.");
  });

  await test.step("another discussion knows that it is not merged, and only Git can change that", async () => {
    await octave.row("Octave", "Agent diagnostics").click();
    await button(octave, "Memory").click();
    await octave.message.fill("Was the currency merged?");
    await expect(status(octave)).toContainText("it has commits that main does not have, so Octave knows of no merge.");
    await expect(pane(octave).getByRole("region", { name: "Earlier work" })).toContainText("Implementation of the quick fix");
    await status(octave).getByRole("button", { name: /^Actions for/ }).click();
    await expect(button(octave, "Leave out here")).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Correct for|Undo last change)/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await octave.screenshot("evidence-01-not-merged");
  });

  const branch = git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/octave").trim();
  await test.step("a merge in a terminal, and its revert", async () => {
    git(root, "merge", "--quiet", "--no-ff", "--no-edit", branch);
    await octave.message.fill("Was the currency merged by now?");
    await expect.poll(async () => { await octave.message.press("End"); await octave.message.pressSequentially("?"); return status(octave).innerText(); }, { intervals: [1000] }).toContain("it is merged into main. Git shows commit");
    await status(octave).getByRole("button", { name: /^Actions for/ }).click();
    await button(octave, "Show where it comes from").click();
    await expect(status(octave)).toContainText(/Git: \w{7} is in main at \w{7}/);
    await octave.screenshot("evidence-02-merged");
    git(root, "revert", "--no-edit", "-m1", "HEAD");
    await expect.poll(async () => { await octave.message.pressSequentially("?"); return status(octave).innerText(); }, { intervals: [1000] }).toContain("main does not have the change now.");
    await octave.screenshot("evidence-03-reverted");
  });

  await test.step("the person drops it, and takes it up again", async () => {
    await octave.row("Octave", "Add a currency").click();
    await button(octave, "Discussion menu").click();
    await octave.screenshot("evidence-04-drop");
    await button(octave, "Drop this work").click();
    await expect(octave.row("Octave", "Add a currency").filter({ hasText: "Dropped" })).toHaveCount(1);
    await octave.row("Octave", "Agent diagnostics").click();
    // A question about it would bring its outcome along.
    await octave.message.fill("Go on");
    await button(octave, "Not sent").click();
    await expect(status(octave)).toContainText("Dropped");
    await octave.screenshot("evidence-05-dropped");
    // Without open work, the sessions of a discussion fold away.
    const sessions = button(octave, "Implementation sessions");
    await expect(sessions).toHaveAttribute("aria-expanded", "false");
    await sessions.click();
    await octave.row("Octave", "Add a currency").click();
    await button(octave, "Discussion menu").click();
    await button(octave, "Take this work up again").click();
    await expect(octave.row("Octave", "Add a currency").filter({ hasText: "Dropped" })).toHaveCount(0);
  });

  expect(mine()).toEqual(before);
  await octave.quit();
});
