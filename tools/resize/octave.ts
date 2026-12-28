import { basename } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { join } from "node:path";
import type { ScenarioName } from "../../packages/contracts/src/index.ts";
import { electronPath, launchEnvironment, newId } from "../launch.ts";

export interface Octave {
  app: ElectronApplication;
  page: Page;
  close: () => Promise<void>;
}

/** A hidden window with a disposable profile and sample agents. */
export async function openOctave(build: string, root: string, scenario: ScenarioName): Promise<Octave> {
  const launch = { profile: { id: basename(root), root, kind: "test" as const }, launchId: `resize-${newId()}`, branch: "benchmark", scenario, hidden: true };
  const app = await _electron.launch({ executablePath: electronPath({ hidden: true }), args: [join(build, "main.js")], env: launchEnvironment(launch), timeout: 20_000 });
  try {
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.getByTestId("profile").waitFor({ timeout: 20_000 });
    return { app, page, close: () => app.close() };
  } catch (error) {
    await app.close();
    throw error;
  }
}
