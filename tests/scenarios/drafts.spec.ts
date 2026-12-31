import { join } from "node:path";
import { channels, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { chooseModel, field } from "../support/select.ts";

type Window = { octave: OctaveBridge };

const first = ({ page }: Instance) => page.getByLabel("First message");
const goal = ({ page }: Instance) => page.getByLabel("Implementation goal");
const quickFix = ({ page }: Instance) => page.getByRole("dialog", { name: "Quick fix" }).getByRole("textbox", { name: "Goal" });
const project = ({ page }: Instance, name: string) => page.getByRole("navigation", { name: "Project" }).getByRole("button", { name }).click();
const closed = ({ page }: Instance) => expect(page.locator("dialog")).toHaveCount(0);

async function openNew(octave: Instance, name: string, mode: "Discussion" | "Implementation") {
  // The shortcut does nothing before the workspace is there, as right after a reload.
  await expect(octave.row("Octave", "Agent diagnostics")).toBeVisible();
  await octave.page.keyboard.press("ControlOrMeta+n");
  await project(octave, name);
  await octave.page.getByRole("group", { name: "Mode" }).getByRole("button", { name: mode }).click();
}
async function openQuickFix({ page }: Instance) {
  await page.getByRole("button", { name: "Discussion menu", exact: true }).click();
  await page.getByRole("button", { name: "Quick fix…", exact: true }).click();
}

/** The next answer to a command waits until the test lets it go. The core has taken the command by then, as when it is busy. */
const holdNext = ({ app }: Instance, type: string) =>
  app.evaluate(({ ipcMain }, [channel, name]) => {
    type Handler = (event: unknown, command: { type: string }) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const original = handlers.get(channel!)!;
    handlers.set(channel!, async (event, command) => {
      if (command.type !== name) return original(event, command);
      handlers.set(channel!, original);
      const answer = await original(event, command);
      await new Promise<void>((resolve) => Object.assign(globalThis, { letGo: resolve }));
      return answer;
    });
  }, [channels.command, type]);
const letGo = ({ app }: Instance) => app.evaluate(() => (globalThis as unknown as { letGo: () => void }).letGo());

test("every prompt survives closing, switching, a reload and a restart, each in its own place", async ({ lab }) => {
  test.setTimeout(90_000);
  const octave = await lab.open("drafts");
  const { page } = octave;
  const shot = (name: string) => octave.screenshot(`drafts-${name}`);

  await test.step("two sessions keep their own message, also right after the last key", async () => {
    await octave.row("Octave", "Agent diagnostics").click();
    await octave.message.fill("");
    await page.keyboard.type("For diagnostics");
    await octave.row("OES", "Passenger types").click();
    await octave.message.click();
    await page.keyboard.type("For passengers");
    for (let round = 0; round < 3; round += 1) {
      await octave.row("Octave", "Agent diagnostics").click();
      await expect(octave.message).toHaveValue("For diagnostics");
      await octave.row("OES", "Passenger types").click();
      await expect(octave.message).toHaveValue("For passengers");
    }
    await shot("session");
  });

  await test.step("the dialogs keep one for each project and mode", async () => {
    for (const [name, mode] of [["OES", "Discussion"], ["OES", "Implementation"], ["Octave", "Discussion"], ["Octave", "Implementation"]] as const) {
      await openNew(octave, name, mode);
      const field = mode === "Discussion" ? first(octave) : goal(octave);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("");
      await page.keyboard.type(`${mode} in ${name}`);
      await page.keyboard.press("Escape");
      await closed(octave);
    }
    await octave.row("Octave", "Agent diagnostics").click();
    await openQuickFix(octave);
    await expect(quickFix(octave)).toHaveValue("");
    await page.keyboard.type("Fix diagnostics");
    await page.keyboard.press("Escape");
    await closed(octave);
    await octave.row("OES", "Passenger types").click();
    await openQuickFix(octave);
    await expect(quickFix(octave)).toHaveValue("");
    await page.keyboard.press("Escape");
    await closed(octave);
  });

  await test.step("one is sent and another is cleared, and the rest stay after a reload", async () => {
    await openNew(octave, "OES", "Discussion");
    await expect(first(octave)).toHaveValue("Discussion in OES");
    await shot("discussion");
    await page.keyboard.press("ControlOrMeta+Enter");
    await closed(octave);
    await expect(page.locator(".request").filter({ hasText: "Discussion in OES" })).toHaveCount(1);
    await expect(octave.message).toHaveValue("");
    await openNew(octave, "Octave", "Implementation");
    await expect(goal(octave)).toHaveValue("Implementation in Octave");
    await goal(octave).fill("");
    await page.keyboard.press("Escape");
    await closed(octave);

    await openNew(octave, "Octave", "Discussion");
    await expect(first(octave)).toHaveValue("Discussion in Octave");
    await first(octave).press("End");
    await page.keyboard.type("!");
    await page.reload();
  });

  const check = async (now: Instance) => {
    await openNew(now, "OES", "Discussion");
    await expect(first(now)).toHaveValue("");
    await now.page.keyboard.press("ControlOrMeta+i");
    await expect(goal(now)).toHaveValue("Implementation in OES");
    await now.screenshot("drafts-implementation");
    await project(now, "Octave");
    await expect(goal(now)).toHaveValue("");
    await now.page.keyboard.press("ControlOrMeta+i");
    await expect(first(now)).toHaveValue("Discussion in Octave!");
    await now.page.keyboard.press("Escape");
    await closed(now);
    await now.row("Octave", "Agent diagnostics").click();
    await expect(now.message).toHaveValue("For diagnostics");
    await openQuickFix(now);
    await expect(quickFix(now)).toHaveValue("Fix diagnostics");
    await now.screenshot("drafts-quick-fix");
    await now.page.keyboard.press("Escape");
    await closed(now);
    await now.row("OES", "Passenger types").click();
    await expect(now.message).toHaveValue("For passengers");
  };
  await check(octave);
  await octave.quit();
  await check(await lab.open("drafts"));
});

test("a reload right after the last key keeps it in every field", async ({ lab }) => {
  const octave = await lab.open("drafts-reload");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.message.fill("Message");
  await octave.message.press("!");
  await page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.message).toHaveValue("Message!");
  for (const [open, field] of [
    [() => openNew(octave, "Octave", "Implementation"), goal],
    [() => openQuickFix(octave), quickFix],
  ] as const) {
    await open();
    await field(octave).fill("Goal");
    await field(octave).press("!");
    await page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await open();
    await expect(field(octave)).toHaveValue("Goal!");
    await page.keyboard.press("Escape");
    await closed(octave);
  }
});

test("a cleared prompt stays empty when an earlier save is answered late", async ({ lab }) => {
  const octave = await lab.open("drafts-late");
  const { page } = octave;
  await openNew(octave, "Octave", "Discussion");
  await holdNext(octave, "prompt.save");
  await first(octave).fill("Earlier");
  await first(octave).fill("");
  await page.keyboard.press("Escape");
  await closed(octave);
  await openNew(octave, "Octave", "Discussion");
  await letGo(octave);
  await expect(first(octave)).toHaveValue("");
  await page.reload();
  await openNew(octave, "Octave", "Discussion");
  await expect(first(octave)).toHaveValue("");
});

test("a quick fix keeps its goal when it cannot start, and what is written after the start", async ({ lab }) => {
  const root = createRepository(join(lab.root, "shop"), { "price.txt": "1\n" });
  const octave = await lab.open("drafts-launch");
  const { page } = octave;
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await page.evaluate(async ([projectId, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId!, [path!]);
  }, [fixtureIds.octave, root]);
  await octave.row("Octave", "Agent diagnostics").click();
  const start = page.getByRole("dialog", { name: "Quick fix" }).getByRole("button", { name: "Start", exact: true });

  await openQuickFix(octave);
  await quickFix(octave).fill("Lower the price");
  await expect(field(page, "Start from")).toContainText("main");
  await chooseModel(page.getByRole("dialog", { name: "Quick fix" }), "Model", "Detailed");
  // The answer gets lost before the core has seen the launch.
  await octave.app.evaluate(({ ipcMain }, channel) => {
    type Handler = (event: unknown, command: { type: string }) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const original = handlers.get(channel)!;
    handlers.set(channel, (event, command) => {
      if (command.type !== "implementation.launch") return original(event, command);
      handlers.set(channel, original);
      throw new Error("Lost");
    });
  }, channels.command);
  await start.click();
  await expect(page.getByRole("dialog", { name: "Quick fix" }).getByRole("alert")).toHaveText("Nothing was started. Try again.");
  await octave.screenshot("drafts-not-started");
  await page.keyboard.press("Escape");
  await closed(octave);
  await openQuickFix(octave);
  await expect(quickFix(octave)).toHaveValue("Lower the price");

  await expect(start).toBeEnabled();
  await holdNext(octave, "implementation.launch");
  await start.click();
  await expect(quickFix(octave)).toHaveJSProperty("readOnly", true);
  await page.keyboard.press("Escape");
  await closed(octave);
  await openQuickFix(octave);
  await quickFix(octave).fill("Something newer");
  await letGo(octave);
  await closed(octave);
  await expect(page.locator(".conversation > header")).toContainText("Lower the price");
  await octave.row("Octave", "Agent diagnostics").click();
  await openQuickFix(octave);
  await expect(quickFix(octave)).toHaveValue("Something newer");
});
