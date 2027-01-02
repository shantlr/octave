import { symlinkSync } from "node:fs";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The real adapters above agents that the test plays, with the permission rules that a real agent gets. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.access.hasRules = true;
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Window = { octave: OctaveBridge };
const stop = (octave: Instance) => octave.page.getByRole("button", { name: "Stop", exact: true });
const answer = (octave: Instance, name: string) => octave.permission.getByRole("button", { name, exact: true });
const warning = "Runs outside the sandbox and can change your repositories.";
/** The answer that stands out from the refusal. */
async function expectMain(octave: Instance) {
  const color = (name: string) => answer(octave, name).evaluate((button) => button.ownerDocument.defaultView!.getComputedStyle(button).backgroundColor);
  await expect.poll(async () => (await color("Allow once")) !== (await color("Deny"))).toBe(true);
}

async function prepare(octave: Instance) {
  await stop(octave).click();
  await octave.page.evaluate(async ([checkout, diagnostics, claude, codex]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(checkout, claude);
    await bridge.chooseAgent(diagnostics, codex);
    await bridge.saveDraft(diagnostics, "");
  }, [fixtureIds.checkout, fixtureIds.diagnostics, claudeCode, codexAgent] as const);
  const states = () => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status));
  await expect.poll(states, { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.page.reload();
}

async function write(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
}

test("a Codex command outside the sandbox warns, and only its exact repeat runs without another question", async ({ lab, agents }) => {
  const octave = await lab.open("outside", { agents: agents.access });
  await prepare(octave);
  await octave.row("Octave", "Agent diagnostics").click();
  await write(octave, "Copy the mockup");
  const codex = await agents.codex("Copy the mockup");
  const { turnId, ...input } = await codex.started(1);
  codex.records({ turnId, ...input });
  codex.says(turnId, "The sandbox stopped the copy, so I need your permission to run it outside.");
  const copy = "cp -R studio/meter/v1 /Users/you/work/shop/docs/meter";
  const once = codex.asks(turnId, "copy", `/bin/zsh -lc '${copy}'`);

  await expect(octave.permission).toContainText(copy);
  await expect(octave.permission).toContainText(warning);
  await expectMain(octave);
  await expect(answer(octave, "Allow for session")).toHaveCount(0);
  const band = octave.permission.locator(".sandbox-warning");
  await expect(band).toBeVisible();
  await octave.screenshot("permission-outside");

  await test.step("the request in the sidebar warns as well", async () => {
    await octave.openRow("OES", "Passenger types");
    await octave.page.getByRole("button", { name: "Permission", exact: true }).hover();
    const panel = octave.page.getByRole("dialog", { name: "Permission requested" });
    await expect(panel).toContainText(copy);
    await expect(panel).toContainText(warning);
    await octave.page.emulateMedia({ reducedMotion: "no-preference" });
    await octave.screenshot("permission-outside-sidebar");
    await panel.evaluate(element => {
      element.addEventListener("transitionend", (event: { propertyName: string; elapsedTime: number }) => {
        if (event.propertyName === "opacity" && !element.matches(":popover-open")) {
          element.ownerDocument.body.dataset.permissionExit = JSON.stringify([event.elapsedTime, element.textContent]);
        }
      });
    });
    const content = await panel.textContent();
    await panel.getByRole("button", { name: "Allow once" }).click();
    await expect(octave.page.locator("body")).toHaveAttribute("data-permission-exit", JSON.stringify([0.12, content]));
    await expect(panel).toBeHidden();
    await octave.screenshot("sidebar-allowed");
    await octave.row("Octave", "Agent diagnostics").click();
  });
  expect(await once).toMatchObject({ decision: "accept" });

  await test.step("Allow for session is offered, and Allow once stays highlighted", async () => {
    const first = codex.asks(turnId, "test-1", "/bin/zsh -lc 'pnpm test'");
    await expect(answer(octave, "Allow for session")).toBeVisible();
    await expectMain(octave);
    const colors = await octave.permission.getByRole("button", { name: /^Allow/ }).evaluateAll((all) => all.map((button) => button.ownerDocument.defaultView!.getComputedStyle(button).backgroundColor));
    expect(new Set(colors).size).toBe(2);
    await expect(octave.permission.last()).toContainText("Repeats run outside the sandbox without asking.");
    await octave.screenshot("permission-outside-session");
    await answer(octave, "Allow for session").click();
    expect(await first).toMatchObject({ decision: "accept" });
    expect(await codex.asks(turnId, "test-2", "/bin/zsh -lc 'pnpm test'")).toMatchObject({ decision: "accept" });
    const other = codex.asks(turnId, "build", "/bin/zsh -lc 'pnpm build'");
    await answer(octave, "Deny").click();
    expect(await other).toMatchObject({ decision: "cancel" });
  });

  await test.step("deny a sidebar request with the keyboard", async () => {
    await octave.openRow("OES", "Passenger types");
    const other = codex.asks(turnId, "lint", "/bin/zsh -lc 'pnpm lint'");
    const badge = octave.page.getByRole("button", { name: "Permission", exact: true });
    await badge.focus();
    await octave.page.keyboard.press("Enter");
    const panel = octave.page.getByRole("dialog", { name: "Permission requested" });
    await expect(panel.getByRole("button", { name: "Deny" })).toBeFocused();
    await octave.screenshot("sidebar-deny");
    await octave.page.keyboard.press("Enter");
    await expect(panel).toBeHidden();
    await expect(badge).toHaveCount(0);
    await octave.screenshot("sidebar-denied");
    expect(await other).toMatchObject({ decision: "cancel" });
    await octave.row("Octave", "Agent diagnostics").click();
  });
  codex.says(turnId, "Copied.");
  codex.uses(turnId, 100);
  codex.completes(turnId);
  await expect(stop(octave)).toBeHidden();
  await octave.quit();
});

test("Claude Code asks with a warning about what leaves its sandbox or its workspace, and an unclear edit is not the person's decision", async ({ lab, agents }, testInfo) => {
  const octave = await lab.open("inside", { agents: agents.access });
  await prepare(octave);
  await octave.openRow("OES", "Passenger types");
  await write(octave, "Try a variant");
  const claude = await agents.claude("Try a variant");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.says("I'll copy the mockup to a new version and change it there.");
  const patch = { name: "Bash", input: { command: "cp -R studio/meter/v1 studio/meter/v2 && python3 - <<'E'\nprint('top:0')\nE", description: "Copy" } };
  claude.usesTool("patch", patch);
  expect(await claude.asks("patch", patch)).toMatchObject({ behavior: "allow" });
  claude.toolEnds("patch");
  await expect(octave.permission).toHaveCount(0);

  const command = "cat studio/meter/v2/design.json\nps -A -o pid,args | grep preview";
  const bash = { name: "Bash", input: { command, description: "Look for the preview" } };
  claude.usesTool("copy", bash);
  const copied = claude.asks("copy", bash);
  await expect(octave.permission.locator("strong")).toHaveText(command);
  await expect(octave.permission).not.toContainText("sandbox");
  await expectMain(octave);
  await expect(answer(octave, "Allow for session")).toHaveCount(0);
  await octave.screenshot("permission-inside");
  await answer(octave, "Allow once").click();
  expect(await copied).toMatchObject({ behavior: "allow" });
  claude.toolEnds("copy");

  const touch = "touch /work/shop/docs/meter.html";
  const leaves = { name: "Bash", input: { command: touch, description: "Create the page", dangerouslyDisableSandbox: true } };
  claude.usesTool("outside", leaves);
  const left = claude.asks("outside", leaves);
  await expect(octave.permission.locator("strong").last()).toHaveText(touch);
  await expect(octave.permission.last()).toContainText(warning);
  await octave.screenshot("permission-claude-outside");
  await answer(octave, "Allow once").click();
  expect(await left).toMatchObject({ behavior: "allow" });
  claude.toolEnds("outside");

  const change = { old_string: "a", new_string: "b" };
  const edit = { name: "Edit", input: { file_path: "/work/shop/README.md", ...change } };
  claude.usesTool("edit", edit);
  const edited = claude.asks("edit", edit);
  await expect(octave.permission.last()).toContainText("Edit /work/shop/README.md");
  await expect(octave.permission.last()).toContainText("Warning: outside the workspace. Only for this one edit.");
  await octave.screenshot("permission-claude-edit");
  await answer(octave, "Deny").click();
  expect(await edited).toMatchObject({ behavior: "deny" });
  claude.toolEnds("edit");

  // Nobody can tell what an edit through this link would create.
  const gone = testInfo.outputPath("gone");
  symlinkSync("/nowhere/sample", gone);
  const unclear = { name: "Edit", input: { file_path: gone, ...change } };
  claude.usesTool("unclear", unclear);
  expect(await claude.asks("unclear", unclear)).toMatchObject({ behavior: "deny" });
  claude.toolEnds("unclear");
  claude.says("You denied the edit of the README. The link named gone leads nowhere, so Octave could not show you what that edit would change.");
  const blocked = octave.page.getByText("Blocked by Octave");
  await expect(blocked).toBeVisible();
  await expect(blocked.locator("..")).toHaveText(/^Blocked by OctaveEdit .*\/gone$/);
  await octave.screenshot("blocked-by-octave");

  await test.step("Stop closes an open request", async () => {
    claude.usesTool("again", bash);
    void claude.asks("again", bash);
    await expect(answer(octave, "Allow once")).toBeVisible();
    await stop(octave).click();
    await expect(answer(octave, "Allow once")).toHaveCount(0);
    await expect(octave.page.getByText("Expired. The agent that asked is gone.").last()).toBeVisible();
  });
  await test.step("it is still there after a reload", async () => {
    await octave.page.reload();
    await octave.openRow("OES", "Passenger types");
    await expect(octave.page.getByText("Blocked by Octave")).toBeVisible();
  });
  await octave.quit();
});
