import type { Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";

/** Old discussions can still have draft code comments. Use that entry point to
 * exercise the review pane without putting Review back in the header. */
export async function openDiscussionReview(page: Page, discussionId: string = fixtureIds.diagnostics) {
  const id = "sample-review-note";
  await page.locator(".right-pane[data-leaving]").waitFor({ state: "detached" });
  await page.evaluate(async ({ id, discussionId }) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    const { repositories, discussions } = await octave.getWorkspace();
    const discussion = discussions.find(item => item.id === discussionId)!;
    const repository = repositories.find(item => [discussion.homeProjectId, ...discussion.linkedProjectIds].includes(item.projectId))!;
    await octave.review.saveComment({
      id, discussionId, repositoryId: repository.id, repositoryName: repository.name, path: "former.txt",
      side: "current", start: 1, end: 1, excerpt: "Sample", revision: { head: null, version: "previous" },
      text: "Earlier comment", isAdded: true,
    });
  }, { id, discussionId });
  // Remove the sample before the pane reads its saved repository and file.
  const chip = page.getByRole("button", { name: /^Open comment on former\.txt/ });
  await chip.evaluate(async (button, { discussionId, id }) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    const removed = octave.review.removeComment(discussionId, id);
    (button as { click(): void }).click();
    await removed;
  }, { id, discussionId });
  await chip.waitFor({ state: "detached" });
}
