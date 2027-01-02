import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, test } from "../support/lab.ts";
import { checkLargeImages } from "../support/large-images.ts";
import { openReplay } from "../support/replay.ts";

type Window = { octave: OctaveBridge };
const screenshot = "test-reports/screenshots/phrase.webp";

test("large images open in Discussion, and above the limit only once after a warning", async ({ lab }) => {
  test.setTimeout(180_000);
  const root = createRepository(join(lab.root, "shop"), { "README.md": "# Shop\n" });
  const octave = await openReplay(lab, "large-images", `The phrase card is ready:\n\n![Phrase](${screenshot})`);
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, root);
  await octave.page.evaluate(async ([id, path]) => {
    const { review } = (globalThis as unknown as Window).octave;
    await review.chooseRepository();
    await review.saveRepositories(id, [path]);
  }, [fixtureIds.octave, root] as const);
  await octave.message.fill("Show me the phrase card");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({ timeout: 30_000 });
  await checkLargeImages(octave, join(root, screenshot), "discussion");
});
