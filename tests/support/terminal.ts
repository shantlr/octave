import { join } from "node:path";
import type { Page } from "@playwright/test";
import { type AgentSelection, type Implementation, type OctaveBridge } from "@octave/contracts";
import type { CommandDraft, TerminalBridge } from "@octave/contracts/terminal";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, type Instance, type Lab } from "./lab.ts";
import { choose, field } from "./select.ts";
import type { StandInAgents } from "./stand-ins.ts";

export type Bridges = { octave: OctaveBridge; octaveTerminal: TerminalBridge };

/** Without the settings of whoever runs the tests. */
export const plainShell = { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] };

/** Ends only when it is told to, and says where it listens. */
const server = (guard: string) => `import { createServer } from "node:http";
${guard}
const port = Number(process.argv[2] ?? process.env.PORT ?? process.env.API_PORT ?? 0);
createServer((_, answer) => answer.end("hello")).on("error", (error) => { console.error(error.code + " on " + port); process.exit(1); }).listen(port, "127.0.0.1", () => console.log("Ready on http://localhost:" + port + "/shop"));
`;

export const createShop = async (lab: Lab, name = "shop") =>
  createRepository(join(lab.root, name), {
    "package.json": JSON.stringify({ name, packageManager: "pnpm@11.25.0", scripts: { dev: "node serve.mjs", test: "node --test", "db:reset": "node reset.mjs --seed" } }),
    "serve.mjs": server((await lab.owner()).node),
    "README.md": `# ${name}\n`,
  });

/** What the pages of the app offer for the terminal. */
export class TerminalView {
  readonly octave: Instance;
  readonly page: Page;
  constructor(octave: Instance) {
    this.octave = octave;
    this.page = octave.page;
  }

  get pane() { return this.page.getByRole("region", { name: "Terminal", exact: true }); }
  get button() { return this.page.locator("header").getByRole("button", { name: "Terminal", exact: true }); }
  get caret() { return this.page.getByRole("button", { name: "Run a command", exact: true }).first(); }
  get menu() { return this.page.getByRole("group", { name: "Saved commands" }); }
  get find() { return this.menu.getByRole("textbox", { name: "Find a command" }); }
  get tabs() { return this.pane.locator(".tab"); }
  get editor() { return this.page.locator("dialog.command-editor"); }
  tab(name: string) { return this.tabs.filter({ has: this.page.locator(".pick").getByText(name, { exact: true }) }); }
  sign(title: string) { return this.page.locator(".discussion").filter({ hasText: title }).locator(".terminal-sign"); }

  /** Lines can be cut anywhere, so the comparison ignores where. */
  expectText(text: string, isThere = true) {
    const flat = (value: string) => value.normalize("NFC").replaceAll(/\s/g, "");
    return expect.poll(async () => flat((await this.pane.locator(".xterm-rows").textContent({ timeout: 1000 }).catch(() => "")) ?? "").includes(flat(text)), { message: `"${text}" in the terminal`, timeout: 10_000 }).toBe(isThere);
  }

  async type(command: string) {
    await this.pane.locator(".terminal-screen").click();
    await this.page.keyboard.type(command);
    await this.page.keyboard.press("Enter");
  }

  async run(name: string, opener = this.caret) {
    await opener.click();
    await this.menu.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  }

  /** The same way as the editor, without its fields. */
  save(discussionId: string, draft: Partial<CommandDraft> & Pick<CommandDraft, "name" | "command">, index = 0) {
    return this.page.evaluate(
      async ([id, values, position]) => {
        const { octave, octaveTerminal } = globalThis as unknown as Bridges;
        const repository = (await octave.getWorkspace()).repositories[position]!;
        return octaveTerminal.saveCommand({ discussionId: id, repositoryId: repository.id }, null, { env: [], port: null, ...values });
      },
      [discussionId, draft, index] as const,
    );
  }

  /** The process ids of everything in the terminals. */
  spaces() { return this.page.evaluate(() => (globalThis as unknown as Bridges).octaveTerminal.getState()); }
}

export const port = (number: number, more: Partial<NonNullable<CommandDraft["port"]>> = {}) => ({ number, passes: true, variable: "PORT", mode: "default" as const, busy: "ask" as const, ...more });

export async function addRepositories({ app, page }: Instance, ...paths: string[]) {
  for (const path of paths) {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, path);
    await page.evaluate(() => (globalThis as unknown as Bridges).octave.review.chooseRepository());
  }
  expect(await page.evaluate(([projectId, list]) => (globalThis as unknown as Bridges).octave.review.saveRepositories(projectId, list), [fixtureIds.octave, paths] as const)).toEqual({ status: "accepted" });
}

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };

export async function implement(octave: Instance, agents: StandInAgents, title: string, edit?: (folder: string) => void): Promise<Implementation> {
  const { page } = octave;
  await page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Bridges;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, agent);
  }, [fixtureIds.diagnostics, claudeCode] as const);
  await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as Bridges).octave.getWorkspace()).catalog.backends.filter(({ kind }) => kind === "live").every(({ availability }) => availability.status === "available")), { timeout: 15_000 }).toBe(true);
  await octave.openRow("Octave", "Agent diagnostics");
  await page.getByRole("button", { name: "Discussion menu", exact: true }).click();
  await page.getByRole("button", { name: "Quick fix…", exact: true }).click();
  await page.getByRole("dialog", { name: "Quick fix" }).getByRole("textbox", { name: "Goal" }).fill(title);
  if (await field(page, "Repository").isVisible()) await choose(page, "Repository", "shop");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  let found: Implementation | undefined;
  await expect.poll(async () => (found = (await page.evaluate(() => (globalThis as unknown as Bridges).octave.getWorkspace())).implementations.find(({ scope }) => scope.title === title)), { timeout: 15_000 }).toBeTruthy();
  const claude = await agents.claude(title);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  edit?.(claude.folder);
  claude.says("The shop shows the price.");
  claude.result([first], 100);
  claude.idle();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
  return found!;
}
