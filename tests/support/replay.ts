import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, type Lab } from "./lab.ts";
import { writeMarkdownRecordings } from "./markdown.ts";

type Window = { octave: OctaveBridge };

/** Agent diagnostics, with Claude Code answering from recordings with made-up text. No process, network or subscription is involved. */
export async function openReplay(lab: Lab, profile: string, reply?: string, options: { home?: string } = {}) {
  const octave = await lab.open(profile, { ...options, agents: { mode: "replay", recordings: writeMarkdownRecordings(join(lab.root, "recordings"), reply) } });
  await octave.row("Octave", "Agent diagnostics").click();
  // This only starts the check. An agent chosen before it ends cannot get a message yet.
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.refreshCatalog());
  await expect.poll(() => octave.page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.find(({ id }) => id === "claude-code")?.availability.status), { timeout: 15_000 }).toBe("available");
  await octave.page.evaluate((id) => (globalThis as unknown as Window).octave.chooseAgent(id, { backendId: "claude-code", modelId: "haiku", thinkingId: null }), fixtureIds.diagnostics);
  // Until the composer shows it, Send still belongs to the agent from before.
  await expect(octave.page.getByRole("combobox", { name: "Model for this discussion" })).toContainText("Haiku");
  return octave;
}
