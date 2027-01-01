import { once } from "node:events";
import { stopChild } from "../support/lifetime.ts";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { defaultDelivery } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { expectGone, isAlive, listeners } from "../support/processes.ts";
import { git, write } from "../../packages/core/test/support/repository.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { addRepositories, createShop, implement, plainShell, port, TerminalView, type Bridges } from "../support/terminal.ts";
import { expectNear } from "../support/near.ts";

/** Real shells, real programs and real ports. The agents are played by the test. */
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

const { diagnostics } = fixtureIds;
const button = ({ page }: Instance, name: string) => page.getByRole("button", { name, exact: true });

async function open(lab: Lab, profile: string, { agents, names = ["shop"], width = 1440, ...options }: { agents?: StandInAgents; names?: string[]; width?: number; askBeforeQuit?: boolean } = {}) {
  const octave = await lab.open(profile, { terminalShell: plainShell, ...(agents && { agents: agents.access }), ...options });
  const problems: string[] = [];
  octave.page.on("pageerror", ({ message, stack }) => problems.push(stack ?? message));
  await resize(octave, width);
  await button(octave, "Stop").click();
  const roots = await Promise.all(names.map((name) => createShop(lab, name)));
  await addRepositories(octave, ...roots);
  await octave.openRow("Octave", "Agent diagnostics");
  return { octave, page: octave.page, view: new TerminalView(octave), roots, problems };
}

async function resize({ app, page }: Instance, width: number, height = 900) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);
  await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
}

/** Every address that would have opened in the browser. */
async function watchBrowser({ app }: Instance) {
  await app.evaluate(({ shell }) => {
    const opened = ((globalThis as unknown as { opened: string[] }).opened = []) as string[];
    shell.openExternal = (address) => Promise.resolve(void opened.push(address));
  });
  return () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
}

/** What the person will click in the next question of the system, and the questions so far. */
const answer = ({ app }: Instance, response: number) =>
  app.evaluate(({ dialog }, choice) => {
    const asked = ((globalThis as unknown as { asked?: string[] }).asked ??= []);
    dialog.showMessageBox = ((...input: unknown[]) => {
      const { message, detail } = input.at(-1) as { message: string; detail: string };
      asked.push(`${message}\n${detail}`);
      return Promise.resolve({ response: choice, checkboxChecked: false });
    }) as unknown as typeof dialog.showMessageBox;
  }, response);
const asked = ({ app }: Instance) => app.evaluate(() => (globalThis as unknown as { asked?: string[] }).asked ?? []);

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port: number } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return number;
}
const isTaken = (number: number) => listeners().some((address) => address.endsWith(`:${number}`));

/** The numbers after a word in the output, such as a process id. */
async function numberAfter(view: TerminalView, word: string) {
  let found: string | undefined;
  await expect.poll(async () => (found = new RegExp(`${word}=(\\d+)`).exec((await view.pane.locator(".xterm-rows").textContent()) ?? "")?.[1])).toBeTruthy();
  return Number(found);
}

/** Runs in the page, where the types of the window are not known here. */
declare const getComputedStyle: (element: unknown, part?: string) => { content: string };

test("shells open, close and go on while their terminal is hidden", async ({ lab }) => {
  const { octave, page, view, roots, problems } = await open(lab, "terminal-shells");

  await test.step("the first look starts a shell in the folder of the person", async () => {
    await expect(view.button).toHaveAttribute("aria-pressed", "false");
    await view.button.click();
    await view.expectText("$");
    await expect(view.button).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("pwd; echo branch=$(git branch --show-current)\n");
    await view.expectText(roots[0]!);
    await view.expectText("branch=main");
    await expect(view.pane.locator(":scope > header")).toHaveText("Terminal");
    await expect(view.pane.getByRole("heading", { name: "Terminal" })).toHaveAttribute("title", `main\n${roots[0]}`);
    // One that waits is not running.
    await expect(view.sign("Agent diagnostics")).toHaveCount(0);
    await octave.screenshot("terminal-shell");
  });

  await test.step("a program shows as running, and hiding the terminal ends nothing", async () => {
    const size = (await view.button.boundingBox())!;
    await page.keyboard.type("echo own=$$; sleep 120 & perl -e '$|=1; alarm 120; sleep 1, print \"tick \" while 1'\n");
    await expect(view.sign("Agent diagnostics")).toHaveAccessibleName(/Running in the terminal: perl/);
    await expect(view.button).toHaveClass(/terminal-live/);
    const { width, height } = (await view.button.boundingBox())!;
    expectNear([width, height], [size.width, size.height]);
    await view.expectText("tick");
    await view.pane.getByRole("button", { name: "Hide terminal" }).click();
    await expect(view.pane).toHaveCount(0);
    await expect(view.button).toHaveClass(/terminal-live/);
    await octave.row("OES", "Passenger types").click();
    await expect(view.button).not.toHaveClass(/terminal-live/);
    await octave.openRow("Octave", "Agent diagnostics");
    await view.button.click();
    await view.expectText("branch=main");
    await view.expectText("tick tick tick");
  });

  await test.step("the plus opens more, and closing asks only while a program runs", async () => {
    const own = await numberAfter(view, "own");
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await expect(view.tabs.locator(".pick")).toHaveText(["Shell", "Shell 2", "Shell 3"]);
    await page.keyboard.type("exit\n");
    await expect(view.tabs.locator(".pick")).toHaveText(["Shell", "Shell 2"]);
    await expect(view.tab("Shell 2")).toHaveAttribute("data-shown", "true");
    await view.tab("Shell 2").getByRole("button", { name: "Close Shell 2" }).click();
    await expect(view.tabs).toHaveCount(1);

    await view.tab("Shell").getByRole("button", { name: "Close Shell" }).click();
    const question = page.getByRole("dialog", { name: "Close Shell?" });
    await expect(question).toContainText("perl, sleep");
    await octave.screenshot("terminal-close-question");
    await question.getByRole("button", { name: "Keep it open" }).click();
    await expect(question).toHaveCount(0);
    expect(isAlive(own)).toBe(true);
    await view.tab("Shell").getByRole("button", { name: "Close Shell" }).click();
    await expect(question.getByRole("button", { name: "Keep it open" })).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(view.tabs).toHaveCount(0);
    await expectGone([own]);
    await expect(view.sign("Agent diagnostics")).toBeHidden();
  });

  await test.step("after the last one there is a choice, and another look starts a new one", async () => {
    await expect(view.pane.locator(".terminal-empty").getByRole("button")).toHaveText(["New shell", "Run a command"]);
    await octave.screenshot("terminal-empty");
    await view.button.click();
    await expect(view.pane).toHaveCount(0);
    await page.getByTestId("thread").focus();
    await page.keyboard.press("ControlOrMeta+Shift+t");
    await expect(view.tabs.locator(".pick")).toHaveText(["Shell"]);
    await view.expectText("$");
    // The keys of the terminal reach the shell, except for those of Octave.
    await page.keyboard.type("echo typed\n");
    await view.expectText("$ echo typed typed");
    // Also C, while it would close selected sessions anywhere else.
    for (const title of ["Agent diagnostics", "Passenger types"]) await octave.row("Octave", title).click({ modifiers: ["ControlOrMeta"] });
    await expect(page.locator(".close-selected")).toBeVisible();
    await view.type("echo ccc");
    await view.expectText("$ echo ccc ccc");
    await expect(page.locator("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Clear selection" }).click();
    await view.pane.locator(".terminal-screen").click();
    await page.keyboard.press("Meta+Shift+t");
    await expect(view.pane).toHaveCount(0);
  });

  await test.step("Escape belongs to the program in the terminal, and hides the terminal from anywhere else", async () => {
    // The key also works while a message is being written.
    await octave.message.press("ControlOrMeta+Shift+t");
    await view.expectText("$ echo typed typed");
    await page.keyboard.type("cat -v\n");
    await expect(view.sign("Agent diagnostics")).toHaveAccessibleName(/cat/);
    await page.keyboard.press("Escape");
    await view.expectText("^[");
    await expect(view.pane).toBeVisible();
    await octave.message.press("Escape");
    await expect(view.pane).toHaveCount(0);
    await expect(view.sign("Agent diagnostics")).toHaveAccessibleName(/cat/);
  });
  expect(problems).toEqual([]);
  await octave.quit();
});

test("commands are saved for a repository, and run beside the shell", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { octave, page, view, problems } = await open(lab, "terminal-commands", { agents, names: ["shop", "docs"] });
  const command = view.editor.getByRole("combobox", { name: "Command" });
  const name = view.editor.getByRole("textbox", { name: "Name", exact: true });
  const portField = view.editor.getByRole("textbox", { name: "Default port" });

  await test.step("the arrow in the header opens the list while the terminal is hidden", async () => {
    await view.caret.click();
    await expect(view.find).toBeFocused();
    await expect(view.menu).toContainText("No command is saved yet.");
    await view.menu.getByRole("button", { name: "Add command…" }).click();
    await expect(view.editor).toContainText("Saved for shop, in all its discussions and implementations.");
  });

  await test.step("the scripts of the checkout are suggested", async () => {
    await expect(command).toBeFocused();
    await expect(view.editor.getByRole("option")).toHaveText([/^pnpm dev.*serve/, /^pnpm test/, /^pnpm db:reset/]);
    await octave.screenshot("terminal-suggestions");
    await page.keyboard.press("Escape");
    await expect(view.editor.getByRole("listbox")).toBeHidden();
    await expect(view.editor).toBeVisible();
    await page.keyboard.type("db");
    await expect(view.editor.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(command).toHaveValue("pnpm db:reset");
    await expect(name).toHaveValue("Db reset");
    // The next choice changes the name as well, until the person writes one.
    await command.fill("");
    await view.editor.getByRole("option", { name: /pnpm dev/ }).click();
    await expect(name).toHaveValue("Dev");
    await name.fill("Dev server");
    await command.fill("");
    await view.editor.getByRole("option", { name: /pnpm test/ }).click();
    await expect(name).toHaveValue("Dev server");
    await command.fill("node serve.mjs");
  });

  await test.step("port options are there only with a port, and variables can be pasted", async () => {
    await expect(portField).toHaveValue("");
    await expect(view.editor.getByRole("group", { name: "Port options" })).toBeHidden();
    await portField.fill("51x73");
    await expect(portField).toHaveValue("5173");
    await expect(view.editor.getByRole("group", { name: "Port options" })).toBeVisible();
    await expect(view.editor.locator(".runs-as")).toContainText("$ PORT=5173 node serve.mjs");
    await octave.screenshot("terminal-editor-port");
    await view.editor.getByRole("checkbox", { name: /Pass the port/ }).uncheck();
    await expect(view.editor.getByRole("textbox", { name: "Environment variable" })).toBeHidden();
    await expect(view.editor.getByRole("radio").first()).toBeHidden();
    await expect(view.editor.locator(".runs-as")).toContainText("$ node serve.mjs");
    await octave.screenshot("terminal-editor-own-port");
    await view.editor.getByRole("checkbox", { name: /Pass the port/ }).check();
    await view.editor.getByRole("radio", { name: /Free port each time/ }).check();
    await view.editor.getByRole("button", { name: "Add variable" }).click();
    await expect(view.editor.getByRole("textbox", { name: "Variable name" })).toBeFocused();
    await page.evaluate(() => {
      const { document, DataTransfer, ClipboardEvent } = globalThis as any;
      const data = new DataTransfer();
      data.setData("text", "# Shop\nTOKEN=hidden-value\nexport MODE='two words'\n");
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(view.editor.getByRole("textbox", { name: "Variable name" })).toHaveCount(2);
    await expect(view.editor.getByRole("textbox", { name: "Variable value" }).last()).toHaveValue("two words");
    await expect(view.editor.locator(".runs-as")).not.toContainText("hidden-value");
    await octave.screenshot("terminal-editor-variables");
  });

  await test.step("an unfinished command waits, and a mistake is named", async () => {
    await page.keyboard.press("Escape");
    if (await button(octave, "Discard").isVisible()) await button(octave, "Discard").click();
    await expect(view.editor).toHaveCount(0);
    await view.caret.click();
    await view.menu.getByRole("button", { name: "Add command…" }).click();
    await expect(command).toHaveValue("node serve.mjs");
    await name.fill("");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(view.editor.getByRole("alert")).toHaveText("Give the command a name.");
    await name.fill("Dev server");
    await expect(view.editor.getByRole("button", { name: "Save" })).toHaveAttribute("aria-keyshortcuts", /\+Enter$/);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(view.editor).toHaveCount(0);
  });

  await test.step("it opens the terminal, has its own output, and shows its port and state", async () => {
    await view.run("Dev server");
    await expect(view.tabs.locator(".pick")).toHaveText(["Dev server"]);
    await view.expectText("Ready on http://localhost:");
    await view.expectText("TOKEN=");
    await view.expectText("hidden-value", false);
    await expect(view.tab("Dev server").locator(".dot")).toHaveAttribute("data-status", "running");
    await expect(view.sign("Agent diagnostics")).toHaveAccessibleName(/Dev server :\d+/);
    const shown = (await view.tab("Dev server").locator(".port").textContent())!;
    expect(isTaken(Number(shown.slice(1)))).toBe(true);

    await test.step("a restart keeps the port and starts the output anew", async () => {
      await view.tab("Dev server").getByRole("button", { name: "Restart Dev server" }).click();
      await view.expectText("Restarted");
      await view.expectText(`Ready on http://localhost${shown}`);
      await expect(view.tab("Dev server").locator(".port")).toHaveText(shown);
      expect(((await view.pane.locator(".xterm-rows").textContent())!.match(/Ready on/g) ?? []).length).toBe(1);
    });
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await view.expectText("$");
    await page.keyboard.type("echo usable\n");
    await view.expectText("echo usable usable");
    await view.tab("Dev server").getByRole("button", { name: "Stop Dev server" }).click();
    await expect(view.tab("Dev server").locator(".dot")).toHaveCount(0);
    expect(isTaken(Number(shown.slice(1)))).toBe(false);
    await expect(view.sign("Agent diagnostics")).toBeHidden();
  });

  await test.step("passed and failed look different, and a finished one can be run again or removed", async () => {
    await view.save(diagnostics, { name: "Check", command: "echo fine" });
    await view.save(diagnostics, { name: "Broken", command: "echo trouble $$; exit 3" });
    const run = view.pane.locator(".run-button");
    await view.run("Check", run);
    await expect(view.tab("Check").locator(".dot")).toHaveAttribute("data-status", "passed");
    await view.run("Broken", run);
    await expect(view.tab("Broken").locator(".dot")).toHaveAttribute("data-status", "failed");
    await view.expectText("Failed with code 3");
    await octave.screenshot("terminal-states");
    // Each run prints another number, so the output of the first is not taken for that of the second.
    const output = async () => (await view.pane.locator(".xterm-rows").textContent()) ?? "";
    const first = await output();
    await view.tab("Broken").getByRole("button", { name: "Run Broken" }).click();
    await expect.poll(async () => (await output()) !== first && (await output()).includes("Failed with code 3")).toBe(true);
    await expect(view.tab("Broken").locator(".dot")).toHaveAttribute("data-status", "failed");
    await view.tab("Broken").getByRole("button", { name: "Remove Broken from this line" }).click();
    await expect(view.tab("Broken")).toHaveCount(0);
  });

  await test.step("the list can be searched and nothing moves when Edit appears", async () => {
    await view.caret.click();
    await expect(view.menu.locator(".item span")).toHaveText(["Dev server", "Check", "Broken"]);
    const row = view.menu.locator(".result").nth(1);
    const places = () => view.menu.locator(".item, .item *").evaluateAll((all) => all.map((element) => { const { x, y, width, height } = element.getBoundingClientRect(); return [x, y, width, height]; }));
    const before = await places();
    await expect(row.getByRole("button", { name: "Edit Check" })).toHaveCSS("opacity", "0");
    await row.hover();
    await expect(row.getByRole("button", { name: "Edit Check" })).toHaveCSS("opacity", "1");
    expectNear(await places(), before);
    await octave.screenshot("terminal-run-menu");
    await view.find.fill("BROK");
    await expect(view.menu.locator(".item span")).toHaveText(["Broken"]);
    await view.menu.getByRole("button", { name: "Edit Broken" }).click();
    await expect(command).toHaveValue("echo trouble $$; exit 3");
    await octave.screenshot("terminal-edit");
    await command.fill("echo mended");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(view.editor).toHaveCount(0);
    await view.caret.click();
    await view.find.fill("mended");
    await page.keyboard.press("Enter");
    await view.expectText("$ echo mended mended");
    await expect(view.tab("Broken").locator(".dot")).toHaveAttribute("data-status", "passed");
  });

  await test.step("another repository has its own list and terminal, and marks where something runs", async () => {
    await view.run("Dev server");
    await view.expectText("Ready on");
    const choice = view.pane.getByRole("radiogroup", { name: "Repository" });
    await expect(choice).toBeVisible();
    await choice.getByText("docs", { exact: true }).click();
    await view.expectText("$");
    await expect(view.tabs.locator(".pick")).toHaveText(["Shell"]);
    await expect(choice.locator("label").filter({ hasText: "shop" }).locator(".dot")).toBeVisible();
    await expect(choice.locator("label").filter({ hasText: "docs" }).locator(".dot")).toHaveCount(0);
    await expect(view.button).toHaveClass(/terminal-live/);
    await octave.screenshot("terminal-repositories");
    await view.caret.click();
    await expect(view.find).toHaveAttribute("placeholder", "Find a command in docs…");
    await expect(view.menu).toContainText("No command is saved yet.");
    await page.keyboard.press("Escape");
    await choice.getByText("shop", { exact: true }).click();
    await view.expectText("Ready on");
  });

  await test.step("an implementation has the same commands in its own checkout, at the same time", async () => {
    const first = (await view.tab("Dev server").locator(".port").textContent())!;
    const { discussionId } = await implement(octave, agents, "Show the price");
    await view.caret.click();
    await expect(view.menu.locator(".item span")).toHaveText(["Dev server", "Check", "Broken"]);
    await view.menu.locator(".item").first().click();
    await view.expectText("Ready on");
    await expect(view.pane.getByRole("radiogroup", { name: "Repository" })).toHaveCount(0);
    const second = (await view.tab("Dev server").locator(".port").textContent())!;
    expect(second).not.toBe(first);
    expect([first, second].map((shown) => isTaken(Number(shown.slice(1))))).toEqual([true, true]);
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await view.expectText("$");
    await page.keyboard.type("echo branch=$(git branch --show-current)\n");
    await view.expectText("branch=octave/show-the-price");
    expect((await view.spaces()).filter((space) => space.discussionId === discussionId)).toHaveLength(1);
    await expect(view.sign("Show the price")).toBeVisible();
    await octave.screenshot("terminal-implementation");

    // Its parent speaks for it while it is folded away.
    const parent = page.locator(".session-parent").filter({ hasText: "Agent diagnostics" });
    await expect(parent.locator(".terminal-sign")).toHaveAccessibleName(/Dev server/);
    await parent.locator(".session-toggle").click();
    await expect(parent.locator(".terminal-sign")).toHaveAccessibleName(new RegExp(`Dev server ${first}, Dev server ${second}`));
    await parent.locator(".session-toggle").click();
  });

  await test.step("another pane takes its place and stops nothing", async () => {
    await button(octave, "Review").click();
    await expect(view.pane).toHaveCount(0);
    await expect(view.button).toHaveClass(/terminal-live/);
    await view.button.click();
    await view.expectText("branch=octave/show-the-price");
  });

  await test.step("a deleted command is gone everywhere", async () => {
    await view.caret.click();
    await view.menu.locator(".result").nth(1).hover();
    await view.menu.getByRole("button", { name: "Edit Check" }).click();
    await view.editor.getByRole("button", { name: "Delete" }).click();
    await expect(view.editor).toHaveCount(0);
    await octave.openRow("Octave", "Agent diagnostics");
    await view.caret.click();
    await expect(view.menu.locator(".item span")).toHaveText(["Dev server", "Broken"]);
    await page.keyboard.press("Escape");
  });
  expect(problems).toEqual([]);
  // The values are nowhere in the repository or the log.
  const folder = join(octave.launch.profile.root, "logs");
  for (const name of readdirSync(folder)) if (statSync(join(folder, name)).isFile()) expect(readFileSync(join(folder, name), "utf8")).not.toContain("hidden-value");
  await octave.quit();
});

test("a port that is in use is asked about before anything stops or starts", async ({ lab, agents }) => {
  const { octave, page, view, problems } = await open(lab, "terminal-ports", { agents });
  const number = await freePort();
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(number) });
  await view.save(diagnostics, { name: "Own port", command: `node serve.mjs ${number}`, port: port(number, { passes: false }) });
  await view.save(diagnostics, { name: "Never asks", command: "node serve.mjs $API_PORT", port: port(number, { variable: "API_PORT", busy: "free" }) });
  const question = page.getByRole("dialog", { name: `Port ${number} is in use` });

  const stranger = spawn(process.execPath, ["-e", `${(await lab.owner()).node}require("http").createServer((_, a) => a.end()).listen(${number}, "127.0.0.1", () => console.log("up"))`], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(stranger.stdout, "data", { signal: AbortSignal.timeout(10000) });
    await test.step("a program that Octave does not know is named", async () => {
      await view.run("Dev");
      await expect(question).toContainText("node");
      await expect(question).toContainText("Anything it has not saved is lost.");
      await expect(question.getByRole("button", { name: "Use a free port" })).toBeFocused();
      await octave.screenshot("terminal-port-question");
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toHaveCount(0);
      expect(isAlive(stranger.pid!)).toBe(true);
      expect((await view.spaces()).flatMap(({ tabs }) => tabs).filter(({ status }) => status === "running")).toEqual([]);
    });

    await test.step("a free port leaves it alone", async () => {
      await view.run("Dev");
      await question.getByRole("button", { name: "Use a free port" }).click();
      await view.expectText("Ready on");
      await expect(view.tab("Dev").locator(".port")).not.toHaveText(`:${number}`);
      await view.run("Never asks");
      await view.expectText("Ready on");
      await expect(question).toHaveCount(0);
      await expect(view.tab("Never asks").locator(".port")).not.toHaveText(`:${number}`);
      expect(isAlive(stranger.pid!)).toBe(true);
    });

    await test.step("a command with its own port is not checked, and fails by itself", async () => {
      await view.run("Own port");
      await expect(view.tab("Own port").locator(".dot")).toHaveAttribute("data-status", "failed");
      await view.expectText(`EADDRINUSE on ${number}`);
    });

    await test.step("stopping it makes room", async () => {
      await view.tab("Dev").getByRole("button", { name: "Stop Dev" }).click();
      await expect(view.tab("Dev").locator(".dot")).toHaveCount(0);
      await view.run("Dev");
      await expect(question.getByRole("button", { name: "Use a free port" })).toBeFocused();
      await page.keyboard.press("ControlOrMeta+Enter");
      await view.expectText(`Ready on http://localhost:${number}`);
      await expect(question).toHaveCount(0);
      await expect.poll(() => stranger.exitCode ?? stranger.signalCode).not.toBeNull();
    });
  } finally {
    await stopChild(stranger);
  }

  await test.step("one that Octave started is named with its discussion", async () => {
    await implement(octave, agents, "Show the price");
    await view.run("Dev");
    await expect(question).toContainText("Dev");
    await expect(question).toContainText("Agent diagnostics");
    await expect(question).toContainText("Stop it there and start “Dev” here, or start on another port.");
    await octave.screenshot("terminal-port-ours");
    await question.getByRole("button", { name: "Stop it and start" }).click();
    await view.expectText(`Ready on http://localhost:${number}`);
    await expect(view.sign("Show the price")).toHaveAccessibleName(new RegExp(`Dev :${number}`));
  });
  expect(problems).toEqual([]);
  await octave.quit();
  expect(isTaken(number)).toBe(false);
});

test("the line can be ordered and scrolls instead of growing", async ({ lab }) => {
  const { octave, page, view, problems } = await open(lab, "terminal-line");
  const names = () => view.tabs.locator(".pick").allTextContents();
  await view.button.click();
  await view.expectText("$");
  for (const count of [2, 3, 4]) {
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await expect(view.tabs).toHaveCount(count);
  }
  const centerOf = async (name: string) => {
    const { x, y, width, height } = (await view.tab(name).locator(".pick").boundingBox())!;
    return [x + width / 2, y + height / 2] as const;
  };
  const pickUp = async (name: string, by: number) => {
    const [x, y] = await centerOf(name);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by / 2, y, { steps: 3 });
    await page.mouse.move(x + by, y, { steps: 3 });
  };

  await test.step("a click selects and a drag orders", async () => {
    await view.tab("Shell 2").locator(".pick").click();
    await expect(view.tab("Shell 2")).toHaveAttribute("data-shown", "true");
    await pickUp("Shell", 190);
    await expect(view.tab("Shell")).toHaveAttribute("data-held", "true");
    await octave.screenshot("terminal-drag");
    // Nothing slides once more after the drop.
    await view.pane.locator(".tab-strip").evaluate((strip) => {
      (globalThis as any).slides = 0;
      strip.addEventListener("transitionrun", ({ target, propertyName }: any) => {
        if (target.matches(".tab") && propertyName === "transform") (globalThis as any).slides += 1;
      });
    });
    await page.mouse.up();
    await expect.poll(names).toEqual(["Shell 2", "Shell 3", "Shell", "Shell 4"]);
    await expect(view.tab("Shell 2")).toHaveAttribute("data-shown", "true");
    expect(await page.evaluate("slides")).toBe(0);
  });

  await test.step("Escape puts it back, and Option with an arrow moves one place", async () => {
    await pickUp("Shell 2", 190);
    await expect(view.tab("Shell 2")).toHaveAttribute("data-held", "true");
    await page.keyboard.press("Escape");
    await expect(view.tab("Shell 2")).not.toHaveAttribute("data-held");
    await page.mouse.up();
    // The drag comes first, and the terminal does not hide with it.
    await expect(view.pane).toBeVisible();
    expect(await names()).toEqual(["Shell 2", "Shell 3", "Shell", "Shell 4"]);
    await view.tab("Shell 4").locator(".pick").focus();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect.poll(names).toEqual(["Shell 2", "Shell 3", "Shell 4", "Shell"]);
    await expect(view.tab("Shell 4").locator(".pick")).toBeFocused();
    await page.keyboard.press("Alt+ArrowRight");
    await expect.poll(names).toEqual(["Shell 2", "Shell 3", "Shell", "Shell 4"]);
    expect((await view.spaces())[0]!.tabs.map(({ name }) => name)).toEqual(["Shell 2", "Shell 3", "Shell", "Shell 4"]);
  });

  await test.step("a command that ends meanwhile does not disturb the hand", async () => {
    await view.save(diagnostics, { name: "Short", command: "sleep 2" });
    await view.run("Short");
    await expect(view.tab("Short").locator(".dot")).toHaveAttribute("data-status", "running");
    await view.tab("Shell 2").scrollIntoViewIfNeeded();
    await pickUp("Shell 2", 100);
    const place = await view.tab("Shell 2").boundingBox();
    await expect.poll(async () => (await view.spaces())[0]!.tabs.find(({ name }) => name === "Short")!.status).toBe("passed");
    expectNear(await view.tab("Shell 2").boundingBox(), place);
    await expect(view.tab("Shell 2")).toHaveAttribute("data-held", "true");
    await page.mouse.up();
    await expect(view.tab("Short").locator(".dot")).toHaveAttribute("data-status", "passed");
    expect(await names()).toEqual(["Shell 3", "Shell 2", "Shell", "Shell 4", "Short"]);
  });

  await test.step("many of them scroll sideways, and the buttons stay", async () => {
    for (let count = 6; count <= 9; count += 1) {
      await view.pane.getByRole("button", { name: "New shell" }).click();
      await expect(view.tabs).toHaveCount(count);
    }
    expect(await view.pane.locator(".tab-strip").evaluate((strip) => strip.scrollWidth > strip.clientWidth)).toBe(true);
    await expect(view.pane.getByRole("button", { name: "New shell" })).toBeInViewport({ ratio: 1 });
    await expect(view.pane.locator(".run-button")).toBeInViewport({ ratio: 1 });
    await expect(view.tabs.last()).toBeInViewport({ ratio: 0.9 });
    await octave.screenshot("terminal-many");
  });
  expect(problems).toEqual([]);
  await octave.quit();
});

/** The tabs that start a motion from now on, with how they do. It goes on until the page closes. */
async function watchMotions({ page }: Instance) {
  await page.evaluate(() => {
    const all = globalThis as any;
    all.starts = [];
    const { animate } = all.Element.prototype;
    all.Element.prototype.animate = function (...input: unknown[]) {
      if (this.matches(".tab")) all.starts.push(`${this.querySelector(".pick").textContent} ${this.hasAttribute("data-leaving") ? "closes" : "opens"}`);
      return animate.apply(this, input);
    };
  });
  /** Those since the last time, each once. */
  return () => page.evaluate(() => [...new Set((globalThis as any).starts.splice(0) as string[])]);
}

test("tabs open and close with a motion, and the output of another tab fades in", async ({ lab }) => {
  test.setTimeout(120_000);
  const { octave, page, view, problems } = await open(lab, "terminal-motion", { names: ["shop", "docs"] });
  await view.save(diagnostics, { name: "Dev", command: "echo serving; sleep 120" });
  const plus = view.pane.getByRole("button", { name: "New shell" });
  const strip = view.pane.locator(".tab-strip");
  const leaving = view.pane.locator(".tab[data-leaving]");
  const names = () => view.tabs.locator(".pick").allTextContents();
  const close = (name: string) => view.tab(name).getByRole("button", { name: /^(Close|Remove) / }).click();
  const stateOf = async (name: string) => {
    const tab = (await view.spaces()).flatMap(({ tabs }) => tabs).find((other) => other.name === name);
    // A stop asks the system several times what still runs, and a busy computer takes its time for that.
    return tab?.isEnding ? "stopped" : tab?.status;
  };
  const expectVisible = () => expect(view.pane.locator(".terminal-screen")).toHaveCSS("opacity", "1");
  const motions = await watchMotions(octave);

  await test.step("what comes with the pane has no motion of its own", async () => {
    await view.button.click();
    await view.expectText("$");
    await expectVisible();
    expect(await motions()).toEqual([]);
  });

  await test.step("a new shell opens after the last tab, and takes the keyboard at once", async () => {
    await plus.click();
    await page.keyboard.type("echo typed-$((40 + 2))\n");
    await view.expectText("typed-42");
    expect(await names()).toEqual(["Shell", "Shell 2"]);
    expect(await motions()).toEqual(["Shell 2 opens"]);
  });

  await test.step("another tab comes with its text, and no tab moves", async () => {
    await view.tab("Shell").locator(".pick").click();
    await page.keyboard.type("echo first-$((1 + 1))\n");
    await view.expectText("first-2");
    await view.tab("Shell 2").locator(".pick").click();
    await page.keyboard.type("echo more-$((4 + 4))\n");
    await view.expectText("more-8");
    await view.expectText("typed-42");
    await expectVisible();
    expect(await motions()).toEqual([]);
  });

  await test.step("a tab in the middle closes", async () => {
    await view.run("Dev", view.pane.locator(".run-button"));
    await view.expectText("serving");
    await expect.poll(names).toEqual(["Shell", "Shell 2", "Dev"]);
    await close("Shell 2");
    await expect.poll(names).toEqual(["Shell", "Dev"]);
    await expect(leaving).toHaveCount(0);
    expect(await motions()).toEqual(["Dev opens", "Shell 2 closes"]);
  });

  // The first moment after the close, as for the second half of a double click. The keyboard has no count.
  const closeAndStop = async (detail: number) => {
    await page.evaluate((count) => {
      const { document, MutationObserver, MouseEvent } = globalThis as any;
      const line = document.querySelector(".tab-strip");
      new MutationObserver((_: unknown, observer: any) => {
        if (!line.hasAttribute("data-settling")) return;
        observer.disconnect();
        line.querySelector('[aria-label="Stop Dev"]').dispatchEvent(new MouseEvent("click", { bubbles: true, detail: count }));
        line.setAttribute("data-clicked", count);
      }).observe(line, { attributes: true });
    }, detail);
    await plus.click();
    await expect(view.tabs).toHaveCount(3);
    const name = (await names()).at(-1)!;
    await view.expectText("$");
    await close(name);
    await expect(view.tab(name)).toHaveCount(0);
    await expect(strip).toHaveAttribute("data-clicked", String(detail));
    await expect(strip).not.toHaveAttribute("data-settling");
  };
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await test.step(`a double click on Close does not stop the next tab, with ${reducedMotion}`, async () => {
      await page.emulateMedia({ reducedMotion });
      await motions();
      await closeAndStop(1);
      expect(await stateOf("Dev")).toBe("running");
      expect(await motions()).toHaveLength(reducedMotion === "reduce" ? 0 : 2);
    });
  }
  await test.step("the keyboard can stop it at once", async () => {
    await closeAndStop(0);
    await expect.poll(() => stateOf("Dev")).toBe("stopped");
  });

  await test.step("a running program keeps its tab until the answer", async () => {
    await plus.click();
    await expect(view.tabs).toHaveCount(3);
    await view.expectText("$");
    await page.keyboard.type("sleep 120\n");
    await expect.poll(() => stateOf("Shell 2")).toBe("running");
    await motions();
    await close("Shell 2");
    await expect(page.getByRole("dialog", { name: "Close Shell 2?" })).toBeVisible();
    expect(await motions()).toEqual([]);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(view.tabs).toHaveCount(2);
    expect(await motions()).toEqual(["Shell 2 closes"]);
  });

  await test.step("many at once leave no gap and no leftover", async () => {
    // Without waiting for one of them, and without the time that the test needs for a click.
    await page.evaluate(async () => {
      const { document, requestAnimationFrame } = globalThis as any;
      for (let count = 0; count < 5; count += 1) {
        document.querySelector(".new-shell").click();
        await new Promise(requestAnimationFrame);
      }
    });
    await expect.poll(async () => (await view.spaces())[0]!.tabs.length).toBe(7);
    await page.evaluate(() => [...(globalThis as any).document.querySelectorAll('.tab [aria-label^="Close"]')].slice(0, 5).forEach((button: any) => button.click()));
    await plus.click();
    await expect(view.tabs).toHaveCount(3);
    await expect(leaving).toHaveCount(0);
    await expect(view.pane.locator(".tab[data-shown]")).toHaveCount(1);
    await expect(view.tabs.last()).toHaveAttribute("data-shown", "true");
    const gaps = () => view.tabs.evaluateAll((all: any[]) => all.slice(1).map((tab, index) => tab.getBoundingClientRect().left - all[index].getBoundingClientRect().right));
    await expect.poll(async () => (await gaps()).every((gap) => gap >= 0 && gap < 8)).toBe(true);
  });

  await test.step("a tab that is closing cannot be reached, and does not count for a drag", async () => {
    await view.tab("Dev").locator(".pick").click();
    const [first, second, third] = await names();
    // It stays halfway, for as long as the drag takes.
    await page.evaluate(() => {
      const { document, MutationObserver } = globalThis as any;
      const line = document.querySelector(".tab-strip");
      new MutationObserver((_: unknown, observer: any) => {
        observer.disconnect();
        for (const motion of ((globalThis as any).held = line.querySelector("[data-leaving]").getAnimations())) {
          motion.pause();
          motion.currentTime = 110;
        }
      }).observe(line, { attributes: true, attributeFilter: ["data-settling"] });
    });
    await close(second!);
    await expect(leaving).toHaveCount(1);
    await expect(leaving).toHaveAttribute("inert");
    const { x, y, width, height } = (await view.tab(first!).locator(".pick").boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 300, y + height / 2, { steps: 5 });
    await expect(view.tab(first!)).toHaveAttribute("data-held", "true");
    await page.mouse.up();
    await expect.poll(async () => (await view.spaces())[0]!.tabs.map(({ name }) => name)).toEqual([third, first]);
    await page.evaluate("held.forEach((motion) => motion.finish())");
    await expect.poll(names).toEqual([third, first]);
  });

  await test.step("in a full line, a new tab ends in view, and closing another one does not scroll", async () => {
    for (let count = 3; count <= 11; count += 1) {
      await plus.click();
      await expect(view.tabs).toHaveCount(count);
    }
    await expect(view.tabs.last()).toBeInViewport({ ratio: 0.9 });
    // The line follows a tab for as long as something moves.
    await expect.poll(() => strip.evaluate((line) => line.getAnimations({ subtree: true }).length)).toBe(0);
    await strip.evaluate((line) => (line.scrollLeft = 40));
    await close((await names())[2]!);
    await expect(view.tabs).toHaveCount(10);
    await expect(leaving).toHaveCount(0);
    expect(await strip.evaluate((line) => line.scrollLeft)).toBe(40);
    await octave.screenshot("terminal-full-line");
  });

  await test.step("another repository and another look start nothing", async () => {
    const choice = view.pane.getByRole("radiogroup", { name: "Repository" });
    await choice.getByText("docs", { exact: true }).click();
    await view.expectText("$");
    await motions();
    await choice.getByText("shop", { exact: true }).click();
    await expect(view.tabs).toHaveCount(10);
    await view.expectText("$");
    await view.button.click();
    await expect(view.pane).toHaveCount(0);
    await view.button.click();
    await view.expectText("$");
    await expectVisible();
    expect(await motions()).toEqual([]);
    await choice.getByText("docs", { exact: true }).click();
    await expect(view.tabs).toHaveCount(1);
    await view.expectText("$");
  });

  await test.step("the choice after the last one appears", async () => {
    await close("Shell");
    await expect(view.pane.locator(".terminal-empty")).toContainText("Nothing is open here.");
    await expect(view.pane.locator(".terminal-empty")).toHaveCSS("opacity", "1");
  });
  expect(problems).toEqual([]);
  await octave.quit();
});

test("addresses in the output and the port open in the browser", async ({ lab }) => {
  const { octave, page, view } = await open(lab, "terminal-links");
  const opened = await watchBrowser(octave);
  const number = await freePort();
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(number) });
  await view.run("Dev");
  await view.expectText("Ready on");
  await view.tab("Dev").locator(".port").click();
  await expect.poll(opened).toEqual([`http://localhost:${number}/`]);

  const screen = view.pane.locator(".xterm-screen");
  /** The middle of a character on the screen. */
  const at = async (column: number, row: number) => {
    const { width, height } = (await screen.boundingBox())!;
    const rows = await view.pane.locator(".xterm-rows > div").count();
    return { x: ((column + 0.5) * width) / (await columns()), y: ((row + 0.5) * height) / rows };
  };
  let known = 0;
  const columns = async () => (known ||= await view.pane.locator(".xterm-rows > div").first().evaluate((line: any) => {
    const cell = line.ownerDocument.createElement("span");
    cell.textContent = "0".repeat(50);
    line.append(cell);
    const { width } = cell.getBoundingClientRect();
    cell.remove();
    return Math.round((line.closest(".xterm-screen").getBoundingClientRect().width / width) * 50);
  }));
  await screen.hover({ position: await at(15, 2) });
  await expect(view.pane.locator(".xterm")).toHaveAttribute("title", `Open http://localhost:${number}/shop in your browser`);
  await octave.screenshot("terminal-link");
  await screen.click({ position: await at(15, 2) });
  await expect.poll(opened).toHaveLength(2);
  expect((await opened()).at(-1)).toBe(`http://localhost:${number}/shop`);

  await test.step("also when it goes on in the next line, and never by selecting it", async () => {
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await view.expectText("$");
    const long = `https://example.com/${"long/".repeat(16)}end`;
    await page.keyboard.type(`clear; echo ${long}.; echo 'file:///etc/hosts'\n`);
    await view.expectText(`${long}.`);
    await expect.poll(async () => (await view.pane.locator(".xterm-rows > div").first().textContent())!.startsWith("https://example")).toBe(true);
    await screen.click({ position: await at(4, 1) });
    await expect.poll(opened).toHaveLength(3);
    expect((await opened()).at(-1)).toBe(long);
    await screen.dblclick({ position: await at(4, 1) });
    const [from, to] = [await at(2, 0), await at(20, 0)];
    const box = (await screen.boundingBox())!;
    await page.mouse.move(box.x + from.x, box.y + from.y);
    await page.mouse.down();
    await page.mouse.move(box.x + to.x, box.y + to.y, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(box.x + from.x, box.y + from.y + 200);
    await page.mouse.click(box.x + from.x, box.y + from.y + 200);
    await screen.click({ position: await at(8, 2) });
    await page.waitForTimeout(500);
    expect(await opened()).toHaveLength(3);
  });
  await octave.quit();
});

test("Cmd+K clears the terminal while it has the keyboard", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "Control belongs to the shell on other systems");
  const { octave, page, view, problems } = await open(lab, "terminal-clear");
  const rows = async () => (await view.pane.locator(".xterm-rows > div").allTextContents()).map((row) => row.replaceAll("\u00a0", " ").trimEnd()).filter(Boolean);
  /** As far as it goes, or until something can be read. One turn of the wheel moves only a few rows. */
  const scrollUp = async (isEnough: (text: string) => boolean = () => false) => {
    await view.pane.locator(".terminal-screen").hover();
    for (let count = 0; count < 60 && !isEnough((await rows()).join()); count += 1) {
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(20);
    }
  };
  const prompt = ["shop on main", ">"];
  await view.button.click();
  await view.expectText("$");
  await page.keyboard.type("PS1='shop on main\\n> '\nseq 1 300\n");
  await expect.poll(async () => (await rows()).slice(-3)).toEqual(["300", ...prompt]);

  await test.step("the whole prompt and half a command stay, and nothing can be scrolled back to", async () => {
    await page.keyboard.type(`echo ${"a long command ".repeat(7)}`);
    await expect.poll(async () => (await rows()).slice(-2).join("").match(/command/g)?.length).toBe(7);
    const command = (await rows()).slice(-3);
    expect(command[0]).toBe("shop on main");
    await octave.screenshot("terminal-clear-before");
    await scrollUp((text) => text.includes(",150,"));
    expect((await rows()).join()).toContain(",150,");
    await page.keyboard.press("Meta+k");
    await expect.poll(rows).toEqual(command);
    await scrollUp();
    expect(await rows()).toEqual(command);
    await octave.screenshot("terminal-clear-after");
    await page.keyboard.press("Meta+k");
    await page.waitForTimeout(200);
    expect(await rows()).toEqual(command);
    await page.keyboard.type("| wc -w\n");
    await expect.poll(async () => (await rows()).at(-3)?.trim()).toBe("21");
    await page.keyboard.press("Meta+k");
    await expect.poll(rows).toEqual(prompt);
  });

  await test.step("the output does not come back with the tab, the pane or the window", async () => {
    await view.pane.getByRole("button", { name: "New shell" }).click();
    await expect.poll(rows).not.toEqual(prompt);
    await view.tab("Shell").locator(".pick").click();
    await expect.poll(rows).toEqual(prompt);
    await view.pane.getByRole("button", { name: "Hide terminal" }).click();
    await expect(view.pane).toHaveCount(0);
    await view.button.click();
    await expect.poll(rows).toEqual(prompt);
    // As for a minimized window. The page misses the output, and gets the whole screen afterwards.
    const setHidden = (isHidden: boolean) => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, get: () => ${isHidden} }); document.dispatchEvent(new Event("visibilitychange"))`);
    await page.keyboard.type("sleep 1; echo missed-$((1+1))\n");
    await setHidden(true);
    await page.waitForTimeout(1500);
    expect((await rows()).join()).not.toContain("missed-2");
    await setHidden(false);
    await expect.poll(rows).toEqual(["shop on main", "> sleep 1; echo missed-$((1+1))", "missed-2", ...prompt]);
  });

  await test.step("from anywhere else it leaves the terminal alone, and with Shift it opens Memory", async () => {
    const before = await rows();
    await octave.message.click();
    await page.keyboard.press("Meta+k");
    await page.waitForTimeout(500);
    expect(await rows()).toEqual(before);
    await view.pane.locator(".terminal-screen").click();
    await page.keyboard.press("Meta+Shift+k");
    await expect(page.getByRole("complementary", { name: "Knowledge" })).toBeVisible();
    await view.button.click();
    await expect.poll(rows).toEqual(before);
  });

  await test.step("a program goes on, also for somebody who had scrolled up", async () => {
    await page.keyboard.type("seq 1 200; for i in $(seq 1 900); do echo tick $i; sleep 0.05; done | cat\n");
    await view.expectText("tick 5");
    await scrollUp((text) => !text.includes("tick"));
    expect((await rows()).join()).not.toContain("tick");
    await page.keyboard.press("Meta+k");
    await expect.poll(async () => (await rows())[0]).toMatch(/^tick \d+$/);
    const first = Number((await rows())[0]!.split(" ")[1]);
    await octave.screenshot("terminal-clear-program");
    // Long enough for the screen to scroll.
    await expect.poll(async () => Number((await rows()).at(-1)!.split(" ")[1]), { timeout: 20_000 }).toBeGreaterThan(first + 80);
    await page.keyboard.press("Control+c");
    await expect.poll(async () => (await rows()).slice(-2)).toEqual(prompt);
  });

  await test.step("a program in full screen keeps everything, also what was there before", async () => {
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("echo kept-$((1+1)); vim -u NONE -i NONE\n");
    await view.expectText("VIM - Vi IMproved");
    await page.waitForTimeout(300);
    const before = await rows();
    await page.keyboard.press("Meta+k");
    await page.waitForTimeout(500);
    expect(await rows()).toEqual(before);
    await page.keyboard.type(":q\n");
    await view.expectText("kept-2");
    await expect.poll(async () => (await rows()).slice(-2)).toEqual(prompt);
  });

  await test.step("a saved command that has ended leaves nothing", async () => {
    await view.save(diagnostics, { name: "Count", command: "seq 1 100" });
    await view.run("Count");
    await view.expectText("Finished");
    await view.pane.locator(".terminal-screen").click();
    await page.keyboard.press("Meta+k");
    await expect.poll(rows).toEqual([]);
    await octave.screenshot("terminal-clear-command");
    await view.tab("Shell").locator(".pick").click();
    await view.tab("Count").locator(".pick").click();
    await page.waitForTimeout(300);
    expect(await rows()).toEqual([]);
  });
  expect(problems).toEqual([]);
  await octave.quit();
});

test("on other systems, Ctrl+K in the terminal reaches the shell", async ({ lab }) => {
  const { octave, page, view } = await open(lab, "terminal-control-k");
  if (process.platform === "darwin") {
    // The page decides by this which system it is on.
    await page.addInitScript(`Object.defineProperty(navigator, "platform", { get: () => "Linux x86_64" })`);
    await page.reload();
    await page.getByTestId("profile").waitFor();
    await octave.openRow("Octave", "Agent diagnostics");
  }
  await view.button.click();
  await view.expectText("$");
  await page.keyboard.type("echo kept-$((1+1))\n");
  await view.expectText("kept-2");
  await page.keyboard.type("echo gone");
  for (let count = 0; count < 4; count += 1) await page.keyboard.press("ArrowLeft");
  // It deletes the rest of the line there.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("here-$((1+2))\n");
  await view.expectText("here-3");
  await view.expectText("kept-2");
  await view.expectText("gone", false);
  await octave.quit();
});

test("the header becomes icons before it would need a second line", async ({ lab, agents }) => {
  const { octave, page, view } = await open(lab, "terminal-header", { agents });
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(await freePort()) });
  await implement(octave, agents, "Show the price of everything in the shop");
  const header = page.locator(".conversation > header");
  const expectOneLine = async () => {
    expect(await header.evaluate((element) => {
      const parts = [...element.querySelectorAll("button, strong")].filter((part) => part.getBoundingClientRect().width > 0 && !part.closest("[popover]")).map((part) => part.getBoundingClientRect());
      const area = element.getBoundingClientRect();
      const rows = new Set(parts.map(({ top, height }) => Math.round(top + height / 2)));
      return { fits: parts.every(({ left, right }) => left >= area.left && right <= area.right), isOneLine: Math.max(...rows) - Math.min(...rows) <= 2, title: element.querySelector("strong")!.getBoundingClientRect().width >= 40 };
    })).toEqual({ fits: true, isOneLine: true, title: true });
  };

  for (const [kind, title] of [["implementation", "Show the price of everything in the shop"], ["discussion", "Agent diagnostics"]] as const) {
    await test.step(`in ${kind === "discussion" ? "a discussion" : "an implementation"}`, async () => {
      await octave.openRow("Octave", title);
      for (const width of [1440, 1180, 1140, 1000, 860, 760]) {
        await resize(octave, width, 700);
        await expectOneLine();
        await octave.screenshot(`terminal-header-${kind}-${width}`);
      }
      await expect(view.button.locator("span")).toBeHidden();
      await expect(view.button.locator("svg")).toBeVisible();
      await view.button.hover();
      const tip = () => view.button.evaluate((element) => getComputedStyle(element, "::after").content);
      expect(await tip()).toContain("Terminal ⇧⌘T");
      await octave.screenshot(`terminal-header-tip-${kind}`);
      await resize(octave, 1440);
      await expect(view.button.locator("span")).toBeVisible();
      await expect(view.button.locator("svg")).toBeHidden();
      await expect(view.button.locator("kbd")).toBeVisible();
    });
  }

  await test.step("the button says what runs", async () => {
    await view.caret.click();
    await view.menu.locator(".item").first().click();
    await expect(view.button).toHaveClass(/terminal-live/);
    // At rest, only the label. While something runs, the sign stands beside it.
    await view.button.click();
    await expect(view.pane).toHaveCount(0);
    await expect(view.button.locator("span")).toBeVisible();
    await expect(view.button.locator("svg")).toBeVisible();
    await octave.screenshot("terminal-header-running");
    await view.button.hover();
    expect(await view.button.evaluate((element) => getComputedStyle(element, "::after").content)).toMatch(/running: Dev :\d+/);
  });
  await octave.quit();
});

test("a reload ends everything at once, and nothing starts again by itself", async ({ lab }) => {
  const { octave, page, view } = await open(lab, "terminal-reload", { askBeforeQuit: true });
  const number = await freePort();
  await answer(octave, 0);
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(number) });
  await view.button.click();
  await view.expectText("$");
  // One that does not listen to a polite request, and one that has left the terminal.
  await page.keyboard.type(`perl -e '$SIG{HUP}=$SIG{TERM}=$SIG{INT}="IGNORE"; $|=1; print "deaf=$$ "; ${(await lab.owner()).perl} scalar <$owner>' & (nohup node -e 'console.log("away="+process.pid); ${(await lab.owner()).node}' 2>/dev/null | cat) & echo shell=$$\n`);
  const pids = [await numberAfter(view, "deaf"), await numberAfter(view, "away"), await numberAfter(view, "shell")];
  await view.run("Dev");
  await view.expectText("Ready on");
  expect(isTaken(number)).toBe(true);

  await page.reload();
  await page.getByTestId("profile").waitFor();
  await expectGone(pids);
  await expect.poll(() => isTaken(number)).toBe(false);
  expect(await asked(octave)).toEqual([]);
  await expect.poll(async () => (await view.spaces()).length).toBe(0);
  await octave.openRow("Octave", "Agent diagnostics");
  await expect(view.sign("Agent diagnostics")).toHaveCount(0);
  await view.run("Dev");
  await view.expectText(`Ready on http://localhost:${number}`);
  await answer(octave, 1);
  await octave.quit();
  expect(isTaken(number)).toBe(false);
});

test("quitting asks for what runs, and closing a discussion does not", async ({ lab }) => {
  const { octave, page, view } = await open(lab, "terminal-quit", { askBeforeQuit: true, names: ["shop", "docs"] });
  const numbers = [await freePort(), await freePort()] as const;
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(numbers[0]) });
  await view.save(diagnostics, { name: "Docs", command: "node serve.mjs", port: port(numbers[1]) }, 1);
  const startBoth = async () => {
    await view.run("Dev");
    await view.expectText("Ready on");
    await view.pane.getByRole("radiogroup", { name: "Repository" }).getByText("docs", { exact: true }).click();
    await view.run("Docs");
    await view.expectText("Ready on");
    expect(numbers.map(isTaken)).toEqual([true, true]);
    await view.pane.getByRole("radiogroup", { name: "Repository" }).getByText("shop", { exact: true }).click();
  };
  await startBoth();

  await test.step("closing the discussion ends both repositories at once", async () => {
    await answer(octave, 0);
    await button(octave, "Discussion menu").click();
    await button(octave, "Close discussion").click();
    await expect.poll(() => numbers.map(isTaken)).toEqual([false, false]);
    expect(await asked(octave)).toEqual([]);
    await page.evaluate((id) => (globalThis as unknown as Bridges).octave.reopenDiscussion(id), diagnostics);
    await octave.openRow("Octave", "Agent diagnostics");
  });

  await test.step("quitting names what runs, and can be cancelled", async () => {
    await view.run("Dev");
    await view.expectText("Ready on");
    await octave.app.evaluate(({ app }) => app.quit());
    await expect.poll(() => asked(octave)).toHaveLength(1);
    expect((await asked(octave))[0]).toContain(`1 program still runs in a terminal\nQuitting ends it:\n• Dev :${numbers[0]} in “Agent diagnostics”`);
    expect(isTaken(numbers[0])).toBe(true);
    await answer(octave, 1);
  });
  await octave.quit();
  expect(numbers.map(isTaken)).toEqual([false, false]);
});

test("a merge that removes the checkout ends what runs there, and only a cleanup by hand asks", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { octave, page, view, roots } = await open(lab, "terminal-cleanup", { agents, askBeforeQuit: true });
  const number = await freePort();
  await view.save(diagnostics, { name: "Dev", command: "node serve.mjs", port: port(number) });
  await page.evaluate(async (delivery) => {
    const { octave: bridge } = globalThis as unknown as Bridges;
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
  }, { ...defaultDelivery, method: "merge" as const });
  const worktrees = () => git(roots[0]!, "worktree", "list").trim().split("\n").length;
  const completion = page.getByRole("main").getByRole("region", { name: "Completion" });
  const start = async (title: string, file: string) => {
    await implement(octave, agents, title, (folder) => {
      write(folder, { [file]: "export const price = 1;\n" });
      git(folder, "add", "--all");
      git(folder, "commit", "--quiet", "--message", title);
    });
    await view.run("Dev");
    await view.expectText("Ready on");
    await button(octave, "Review").click();
  };
  await answer(octave, 0);

  await test.step("a merge that removes the worktree ends the program without a question", async () => {
    await start("Show the price", "price.ts");
    await button(octave, "Direct local merge").click();
    await button(octave, "Merge into main").click();
    await expect(completion).toContainText("Merged into main");
    await expect.poll(worktrees).toBe(1);
    expect(isTaken(number)).toBe(false);
    expect(await asked(octave)).toEqual([]);
    // The checkout is gone, and the terminal says so.
    await view.button.click();
    await expect(view.pane.getByRole("alert")).toBeVisible();
    await octave.screenshot("terminal-no-checkout");
  });

  await test.step("a merge that keeps the worktree leaves the program alone, and removing it later asks", async () => {
    await start("Show the tax", "tax.ts");
    await page.getByRole("checkbox", { name: "Remove the worktree after a merge" }).uncheck();
    await button(octave, "Merge into main").click();
    await expect(completion).toContainText("Merged into main");
    expect(isTaken(number)).toBe(true);
    expect(await asked(octave)).toEqual([]);

    const remove = button(octave, "Remove worktree").first();
    await remove.click();
    await expect.poll(() => asked(octave)).toHaveLength(1);
    expect((await asked(octave))[0]).toContain(`1 program still runs in a terminal\n• Dev :${number} in “Show the tax”\n\nThe worktree is removed, so it has to end first.`);
    expect(isTaken(number)).toBe(true);
    expect(worktrees()).toBe(2);

    await answer(octave, 1);
    await remove.click();
    await expect.poll(worktrees).toBe(1);
    expect(isTaken(number)).toBe(false);
  });
  await octave.quit();
});
