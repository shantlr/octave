import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Launch } from "../../apps/desktop/src/main/launch.ts";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { electronPath, launchEnvironment } from "../../tools/launch.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { expectGone, isAlive } from "../support/processes.ts";
import { readDiagnostics } from "../support/report.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** What a person can do after a start, and what a start that failed leaves alone. The agents are played by the test. */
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

type Window = { octave: OctaveBridge };
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const { checkout, diagnostics } = fixtureIds;
const button = ({ page }: Instance, name: string) => page.getByRole("button", { name, exact: true });
const count = (octave: Instance, name: string) => octave.diagnostics().filter((event) => event.name === name && event.launchId === octave.launchId).length;
const screenshot = (octave: Instance, name: string) => octave.page.screenshot({ path: `test-reports/screenshots/${name}.png`, animations: "disabled", scale: "css" });

/** The only thing that counts as a start: a person opens a discussion and writes. */
async function expectUsable(octave: Instance, text: string, title = "Agent diagnostics") {
  await octave.openRow("Octave", title);
  await expect(octave.message).toBeEditable();
  await octave.message.fill(text);
  await expect.poll(() => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then(({ drafts }) => Object.values(drafts)))).toContain(text);
  await expect.poll(() => count(octave, "startup.usable")).toBe(1);
}

/** Changes the storage of a profile that is closed. */
function change(octave: Instance, ...statements: string[]) {
  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
  try {
    database.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
    for (const statement of statements) database.exec(statement);
  } finally {
    database.close();
  }
}

function read(octave: Instance, query: string) {
  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"), { readOnly: true });
  try {
    return database.prepare(query).all();
  } finally {
    database.close();
  }
}

/** A build whose core says what `script` lets through. `send` is the real way to the main process. */
function changedBuild(lab: Lab, name: string, script: string) {
  const build = join(lab.root, name);
  cpSync(lab.run.build, build, { recursive: true });
  symlinkSync(join(lab.run.build, "../../..", "node_modules"), join(build, "node_modules"));
  writeFileSync(join(build, "package.json"), '{"type":"module"}');
  renameSync(join(build, "core.js"), join(build, "real-core.js"));
  writeFileSync(join(build, "core.js"), `const port = process.parentPort;\nconst send = port.postMessage.bind(port);\nconst start = () => import("./real-core.js");\n${script}\n`);
  return build;
}

/** Without Playwright, which waits for a window. The agents of the test go on meanwhile. */
async function launchAndWait(lab: Lab, launch: Launch, build: string) {
  const child = spawn(electronPath({ hidden: !lab.run.headed }), [join(build, "main.js")], { env: launchEnvironment(launch), stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (data: Buffer) => (stderr += data.toString()));
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  const status = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  clearTimeout(timer);
  const events = readDiagnostics(join(launch.profile.root, "logs")).filter(({ launchId }) => launchId === launch.launchId);
  return { status, stderr, events, names: events.map(({ name }) => name) };
}

async function toClaude(octave: Instance, discussionId: string) {
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, agent);
  }, [discussionId, claudeCode] as const);
}

async function send(octave: Instance, project: string, title: string, text: string) {
  await octave.openRow(project, title);
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
}

test("a fresh profile and a restart end in a workspace where a person can write", async ({ lab }) => {
  const first = await lab.open("restart");
  await expectUsable(first, "Written on the first day");
  const names = first.diagnostics().map(({ name }) => name);
  expect(names.indexOf("core.ready")).toBeLessThan(names.indexOf("startup.usable"));
  const stages = (octave: Instance) => octave.diagnostics().filter(({ name, launchId }) => name === "startup.stage" && launchId === octave.launchId).map(({ reason }) => reason);
  expect(stages(first)).toEqual(expect.arrayContaining(["core", "storage", "services", "recovery", "window", "workspace"]));
  await first.quit();

  const again = await lab.open("restart");
  await again.openRow("Octave", "Agent diagnostics");
  await expect(again.message).toHaveValue("Written on the first day");
  await expectUsable(again, "And on the second");
  await again.quit();
});

test("a window that shows an error is no start", async ({ lab }) => {
  const build = changedBuild(lab, "no-workspace", `
    port.postMessage = (message) => send(message.type === "result" && message.result?.discussions ? { type: "error", id: message.id, message: "Unavailable" } : message);
    void start();
  `);
  const launch = lab.settings("error-page");
  const child = spawn(electronPath({ hidden: !lab.run.headed }), [join(build, "main.js")], { env: launchEnvironment(launch), stdio: "ignore" });
  const names = () => readDiagnostics(join(launch.profile.root, "logs")).map(({ name }) => name);
  try {
    await expect.poll(names, { timeout: 20_000 }).toContain("window.failed");
    expect(names()).toContain("core.ready");
    expect(names()).toContain("startup.failed");
    expect(names()).not.toContain("window.ready");
    expect(names()).not.toContain("startup.usable");
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode === null && child.signalCode === null ? child.once("exit", resolve) : resolve(null)));
  }
});

test("a discussion with damaged messages opens as such, also after a restart, and the others work", async ({ lab }) => {
  const octave = await lab.open("unreadable");
  await octave.openRow("OES", "Passenger types");
  await octave.deliver(3);
  await octave.quit();
  // It was the discussion on screen.
  change(octave, `UPDATE runs SET usage = '{broken' WHERE discussion_id = '${checkout}'`);
  const saved = `SELECT entries.*, usage FROM entries JOIN runs ON runs.id = run_id WHERE entries.discussion_id = '${checkout}' ORDER BY entries.position`;
  const before = read(octave, saved);
  expect(before.length).toBeGreaterThan(0);

  for (const round of ["first", "second"]) {
    const again = await lab.open("unreadable");
    await again.openRow("OES", "Passenger types");
    await expect(again.page.getByRole("alert").filter({ hasText: "cannot read the messages" })).toBeVisible();
    if (round === "first") await screenshot(again, "startup-unreadable");
    await again.page.reload();
    await again.openRow("OES", "Passenger types");
    await expect(again.page.getByRole("alert").filter({ hasText: "cannot read the messages" })).toBeVisible();
    await expectUsable(again, `Elsewhere, ${round} time`);
    await again.quit();
    expect(read(again, saved)).toEqual(before);
  }
});

test("damaged orders, agent lists and usage numbers do not keep the workspace closed", async ({ lab, agents }) => {
  const octave = await lab.open("damaged", { agents: agents.access });
  await octave.quit();
  const broken = "[\"half";
  const invalid = JSON.stringify({ backends: [{ id: "claude-code", models: 3 }] });
  for (const content of [broken, invalid]) {
    change(octave,
      `UPDATE projects SET sidebar_order = '${content}'`,
      `INSERT OR REPLACE INTO agent_catalog (only_row, content) VALUES (1, '${content}')`,
      `INSERT OR REPLACE INTO agent_quota (backend_id, content) VALUES ('claude-code', '${content}')`);
    const again = await lab.open("damaged", { agents: agents.access });
    await expectUsable(again, "Still here");
    const { catalog, quotas } = await again.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
    expect(catalog.backends.length).toBeGreaterThan(0);
    // Nobody has been asked, so there is no number. Zero would be one.
    expect(quotas.filter(({ snapshot }) => snapshot?.pools.some(({ meters }) => meters.some(({ usedPercent }) => usedPercent === 0)))).toEqual([]);
    await again.quit();
    expect(read(again, "SELECT DISTINCT sidebar_order FROM projects")).toEqual([{ sidebar_order: content }]);
  }
});

test("without any log, the workspace opens, and a real failure still says why", async ({ lab }) => {
  const octave = await lab.open("no-logs");
  await octave.quit();
  const logs = join(octave.launch.profile.root, "logs");
  rmSync(logs, { recursive: true });
  writeFileSync(logs, "");
  const again = await lab.open("no-logs");
  await again.openRow("Octave", "Agent diagnostics");
  await again.message.fill("Nobody writes this down");
  await expect(again.message).toHaveValue("Nobody writes this down");
  await again.quit();

  // Not a database any more, so nothing can be read safely.
  writeFileSync(join(octave.launch.profile.root, "data", "octave.db"), "damaged ".repeat(2000));
  for (const suffix of ["-wal", "-shm"]) rmSync(join(octave.launch.profile.root, "data", `octave.db${suffix}`), { force: true });
  const failed = await launchAndWait(lab, lab.settings("no-logs"), lab.run.build);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("Octave could not open profile no-logs");

  rmSync(logs);
  mkdirSync(logs);
  const noted = await launchAndWait(lab, lab.settings("no-logs"), lab.run.build);
  expect(noted.names).toContain("startup.failed");
  for (const name of ["core.ready", "window.opened", "run.started"]) expect(noted.names).not.toContain(name);
});

test("a slow core that goes on may take longer than one that is stuck", async ({ lab }) => {
  // Each stage comes late, but every one is further than the last.
  const build = changedBuild(lab, "slow", `
    let last = Promise.resolve();
    const seen = new Set();
    port.postMessage = (message) => {
      const kind = message.stage ?? message.type;
      const delay = (message.type === "progress" || message.type === "ready") && !seen.has(kind) ? 900 : 0;
      seen.add(kind);
      last = last.then(() => new Promise((resolve) => setTimeout(resolve, delay))).then(() => send(message));
    };
    void start();
  `);
  const launch = { ...lab.settings("slow"), startupPatience: 2000 };
  const child = spawn(electronPath({ hidden: !lab.run.headed }), [join(build, "main.js")], { env: launchEnvironment(launch), stdio: "ignore" });
  const events = () => readDiagnostics(join(launch.profile.root, "logs"));
  try {
    await expect.poll(() => events().map(({ name }) => name), { timeout: 40_000 }).toContain("startup.usable");
    expect(events().find(({ name }) => name === "startup.usable")!.durationMs).toBeGreaterThan(2000);
    expect(events().map(({ name }) => name)).not.toContain("startup.failed");
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode === null && child.signalCode === null ? child.once("exit", resolve) : resolve(null)));
  }
});

const stuck: [what: string, stage: string, script: string][] = [
  ["a silent core", "core", `port.on("message", () => {}); setInterval(() => {}, 1000);`],
  ["a core that repeats itself", "recovery", `port.on("message", () => {}); setInterval(() => send({ type: "progress", stage: "recovery", step: 3 }), 50);`],
  ["a workspace that never loads", "workspace", `port.postMessage = (message) => { if (!(message.type === "result" && message.result?.discussions)) send(message); }; void start();`],
  // Its answer comes once the launch is over.
  ["a core that answers too late", "core", `port.postMessage = (message) => setTimeout(() => send(message), 2100); void start();`],
];
for (const [what, stage, script] of stuck) {
  test(`${what} fails the launch once, for good`, async ({ lab }) => {
    const launch = { ...lab.settings("stuck"), startupPatience: 2000 };
    const { status, stderr, events, names } = await launchAndWait(lab, launch, changedBuild(lab, "stuck", script));
    expect(status).toBe(1);
    expect(stderr).toContain(`no more progress at this stage: ${stage}`);
    expect(events.filter(({ name }) => name === "startup.failed").map(({ reason }) => reason)).toEqual([stage]);
    expect(names).not.toContain("startup.usable");
    // One try, and nothing starts over by itself.
    expect(names.filter((name) => name === "app.started")).toHaveLength(1);
    expect(names.filter((name) => name === "core.ready").length).toBeLessThanOrEqual(1);
    expect(names.filter((name) => name === "core.stopped")).toHaveLength(1);
    const again = await lab.open("stuck");
    await expectUsable(again, "It works again");
    await again.quit();
  });
}

test("a discussion with tools and an implementation outlive a restart and a launch that got stuck, without a second prompt", async ({ lab, agents }) => {
  const octave = await lab.open("survive", { agents: agents.access });
  const root = createRepository(join(lab.root, "shop"), { "src/price.ts": "export const price = 1;\n" });
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, root);
  await toClaude(octave, diagnostics);
  await octave.page.evaluate(async ([projectId, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
  }, [fixtureIds.octave, root] as const);
  await octave.openRow("Octave", "Agent diagnostics");
  await button(octave, "Discussion menu").click();
  await button(octave, "Quick fix…").click();
  const dialog = octave.page.getByRole("dialog", { name: "Quick fix" });
  await dialog.getByRole("textbox", { name: "Goal" }).fill("Check the currency");
  await expect(dialog).toContainText("main · ");
  await button(octave, "Start").click();
  await expect(octave.row("Octave", "Check the currency")).toBeVisible();
  const work = (await octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace())).implementations[0]!;
  const implementer = await agents.claude(work.scope.markdown);
  const task = await implementer.message(1);
  implementer.takes(task);
  implementer.init();
  implementer.says("Looking at the price.");
  await send(octave, "Octave", "Agent diagnostics", "Which events matter?");
  const speaker = await agents.claude("Which events matter?");
  const question = await speaker.message(1);
  speaker.takes(question);
  speaker.init();
  speaker.says("The last few.");
  await expect(octave.reply.last()).toHaveText("The last few.");
  await octave.app.close();

  // Nobody gets to the agents this time.
  const failed = await launchAndWait(lab, { ...lab.settings("survive", { agents: agents.access }), startupPatience: 2000 }, changedBuild(lab, "silent", stuck[0]![2]));
  expect(failed.status).toBe(1);
  expect(runnersOf(octave).every(({ supervisor }) => isAlive(supervisor))).toBe(true);
  expect(runnersOf(octave).map(({ done, cancelled, closed }) => [done, cancelled, closed])).toEqual([[0, 0, 0], [0, 0, 0]]);

  const again = await lab.open("survive", { agents: agents.access });
  await expectUsable(again, "A thought in the meantime");
  await expect(again.reply.last()).toHaveText("The last few.");
  await again.openRow("Octave", "Check the currency");
  await expect(button(again, "Stop")).toBeVisible();
  implementer.says(" It is right.");
  implementer.result([task], 100);
  implementer.idle();
  await expect(button(again, "Stop")).toBeHidden();
  await again.openRow("Octave", "Agent diagnostics");
  speaker.says(" Keep ten.");
  speaker.result([question], 100);
  speaker.idle();
  await expect(button(again, "Stop")).toBeHidden();
  await expect(again.reply.last()).toContainText("Keep ten.");
  expect([implementer.received.length, speaker.received.length]).toEqual([1, 1]);
  expect(agents.claudes.filter(({ received }) => received.length > 0)).toHaveLength(2);
  expect(count(again, "run.started")).toBe(0);
  await again.quit();
});

test("an agent that cannot be reached keeps its discussion to itself, and the next message waits for its end", async ({ lab, agents }) => {
  const octave = await lab.open("unattached", { agents: agents.access });
  await octave.openRow("OES", "Passenger types");
  await button(octave, "Stop").click();
  await expect(button(octave, "Stop")).toBeHidden();
  await toClaude(octave, diagnostics);
  await toClaude(octave, checkout);
  await send(octave, "Octave", "Agent diagnostics", "Which events matter?");
  const speaker = await agents.claude("Which events matter?");
  const question = await speaker.message(1);
  speaker.takes(question);
  speaker.init();
  speaker.says("The last few.");
  await expect(octave.reply.last()).toHaveText("The last few.");
  await octave.app.close();
  // As if another version of Octave had started it.
  const folder = join(octave.launch.profile.root, "data", "runners");
  const name = readdirSync(folder).find((file) => file.endsWith(".db"))!;
  const journal = new DatabaseSync(join(folder, name));
  journal.exec("PRAGMA busy_timeout=3000; PRAGMA user_version=2");
  journal.close();

  const again = await lab.open("unattached", { agents: agents.access });
  await again.openRow("Octave", "Agent diagnostics");
  await expect(again.page.getByText("Could not reconnect")).toBeVisible();
  await again.message.fill("And how many?");
  await again.message.press("ControlOrMeta+Enter");
  await expect(again.page.getByRole("group", { name: "Queued message" })).toContainText("Waits until the agent from before is done");
  await screenshot(again, "startup-unattached");

  await send(again, "OES", "Passenger types", "Something else");
  const other = await agents.claude("Something else");
  const message = await other.message(1);
  other.takes(message);
  other.init();
  other.says("Of course.");
  other.result([message], 100);
  other.idle();
  await expect(again.reply.last()).toHaveText("Of course.");
  expect(agents.claudes.some(({ received }) => received.some(({ text }) => text.includes("And how many?")))).toBe(false);

  speaker.result([question], 100);
  speaker.idle();
  // Nobody knows how its work ended, so the person decides about the message, as after every reply that did not finish.
  await again.openRow("Octave", "Agent diagnostics");
  await expect(again.page.getByText("Could not reconnect")).toBeHidden({ timeout: 10_000 });
  await expect(button(again, "Stop")).toBeHidden();
  await button(again, "Send now").click();
  const next = await agents.claude("And how many?");
  const followUp = await next.message(1);
  next.takes(followUp);
  next.init();
  next.says("Ten.");
  next.result([followUp], 100);
  next.idle();
  await expect(again.reply.last()).toHaveText("Ten.");
  await expect(button(again, "Stop")).toBeHidden();
  expect(speaker.received).toHaveLength(1);
  await again.quit();
  await expectGone(again.pids());
});

function runnersOf(octave: Instance) {
  const folder = join(octave.launch.profile.root, "data", "runners");
  return readdirSync(folder).filter((name) => name.endsWith(".db")).map((name) => {
    const journal = new DatabaseSync(join(folder, name), { readOnly: true });
    try {
      return journal.prepare("SELECT supervisor, done, cancelled, closed FROM state").get() as { supervisor: number; done: number; cancelled: number; closed: number };
    } finally {
      journal.close();
    }
  });
}
