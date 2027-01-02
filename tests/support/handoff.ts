import type { OctaveBridge } from "@octave/contracts";
import type { Page } from "@playwright/test";
import { currentHandoff } from "../../apps/desktop/src/renderer/handoff/current.ts";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import type { Instance } from "./lab.ts";

type Window = { octave: OctaveBridge };

/** The way to Handoff: the Brief button of the toolbar, then the button at the bottom of its pane. The pane stays open. */
export async function openHandoff(page: Page) {
  const toggle = page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await page.locator(".right-pane:not([data-leaving])").getByRole("button", { name: /^(Draft|Review) handoff$/ }).click();
}

/**
 * Approves the brief that "Decisions & brief history" shows. In Octave, a brief is approved with the start of its work.
 * This is for tests and scripts that need an approved version, and no implementation.
 */
export async function approveShown(page: Page, discussionId: string) {
  const markdown = (await page.getByLabel("Brief preview").textContent())!;
  const workspace = await page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
  const { brief } = currentHandoff(workspace, workspace.discussions.find(({ id }) => id === discussionId)!);
  const result = await page.evaluate(async ([id, brief, markdown]) => (globalThis as unknown as Window).octave.briefs.approve(id, `brief-${(globalThis as any).crypto.randomUUID()}`, brief, markdown), [discussionId, brief, markdown] as const);
  if (result.status !== "accepted") throw new Error(`The brief was not approved: ${result.reason}`);
}

/** Gives a project these new repositories, each with one commit on main. Work can only start in one. */
export async function addRepositories({ app, page }: Instance, projectId: string, paths: string[]) {
  for (const path of paths) {
    createRepository(path, { "README.md": "# Sample\n" });
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, path);
    await page.evaluate(() => (globalThis as unknown as Window).octave.review.chooseRepository());
  }
  await page.evaluate(([project, paths]) => (globalThis as unknown as Window).octave.review.saveRepositories(project, paths), [projectId, paths] as const);
}
