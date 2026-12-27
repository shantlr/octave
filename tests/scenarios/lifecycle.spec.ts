import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { electronPath, launchEnvironment } from "../../tools/launch.ts";
import { readDiagnostics } from "../support/report.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { expectGone, isAlive, processTree } from "../support/processes.ts";

/** Answers the system dialog instead of a person, and keeps what it said. */
const answerQuit = (octave: Instance, button: number) =>
  octave.app.evaluate(({ dialog }, response) => {
    const state = Object.assign(globalThis, { questions: [] as unknown[] });
    dialog.showMessageBox = ((options: unknown) => {
      state.questions.push(options);
      return Promise.resolve({ response, checkboxChecked: false });
    }) as typeof dialog.showMessageBox;
  }, button);
const questions = (octave: Instance) => octave.app.evaluate(() => (globalThis as unknown as { questions: { message: string; detail: string; buttons: string[] }[] }).questions);
const requestQuit = (octave: Instance) => octave.app.evaluate(({ app }) => void setImmediate(() => app.quit()));

test("quitting with active work asks first, and Stay open changes nothing", async ({ lab }) => {
  const octave = await lab.open("stay", { askBeforeQuit: true });
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.message.fill("Also running");
  await octave.message.press("ControlOrMeta+Enter");
  await octave.deliver(6);
  await expect(octave.row("OES", "Passenger types")).toContainText("Question");

  await answerQuit(octave, 0);
  await requestQuit(octave);
  await expect.poll(() => questions(octave)).toHaveLength(1);
  const [question] = await questions(octave);
  expect(question).toMatchObject({ message: "2 agents are still active", buttons: ["Stay open", "Stop and quit"] });
  expect(question!.detail).toContain("1 is waiting for your answer.");

  await octave.row("OES", "Passenger types").click();
  await octave.page.getByRole("button", { name: "Allow once" }).click();
  await octave.deliver(3);
  // What the agent says after an answer stands below the request.
  await expect(octave.reply.last()).toContainText("compare both fixture sets");

  await answerQuit(octave, 1);
  const pids = octave.pids();
  await requestQuit(octave);
  await expectGone(pids);
  expect(octave.diagnostics().filter(({ name }) => name === "app.quit-answered").map(({ reason }) => reason)).toEqual(["stay", "stop"]);
  expect(octave.diagnostics().map(({ name }) => name)).toContain("core.closed");

  const again = await lab.open("stay");
  await again.row("Octave", "Agent diagnostics").click();
  await expect(again.page.getByText("Interrupted before the reply was finished")).toBeVisible();
  expect(await again.controlAgent({ type: "stats" })).toMatchObject({ connections: 0 });
  await again.quit();
});

test("without a window, Stay open brings the same run back", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "Other systems quit with their last window");
  const octave = await lab.open("windowless", { askBeforeQuit: true });
  await octave.deliver();
  await octave.page.close();
  await octave.deliver();
  await answerQuit(octave, 0);
  const reopened = octave.app.waitForEvent("window");
  await requestQuit(octave);
  octave.page = await reopened;
  await expect(octave.reply).toHaveText("Checkout needs to know the passenger type before it shows a price. Existing fixtures have no type, ");
  expect(await octave.controlAgent({ type: "stats" })).toMatchObject({ connections: 1 });
  await answerQuit(octave, 1);
  await octave.quit();
});

test("quitting without active work, or from the terminal, does not ask", async ({ lab }) => {
  const idle = await lab.open("idle", { scenario: "empty", askBeforeQuit: true });
  await answerQuit(idle, 0);
  const idlePids = idle.pids();
  await requestQuit(idle);
  await expectGone(idlePids);

  const busy = await lab.open("terminal", { askBeforeQuit: true });
  await answerQuit(busy, 0);
  const pids = busy.pids();
  process.kill(busy.pid, "SIGTERM");
  await expectGone(pids);
  expect(busy.diagnostics().map(({ name }) => name)).toContain("core.closed");
  expect(busy.diagnostics().map(({ name }) => name)).not.toContain("app.quit-answered");
});

test("no menu entry closes the window, and the usual ones are still there", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "Other systems keep the default menu");
  const octave = await lab.open("menu", { scenario: "empty" });
  const roles = await octave.app.evaluate(({ Menu }) => {
    const list = (menu: Electron.Menu | null | undefined): string[] => (menu?.items ?? []).flatMap((item) => [String(item.role).toLowerCase(), ...list(item.submenu)]);
    return list(Menu.getApplicationMenu());
  });
  expect(roles).not.toContain("close");
  expect(roles).toEqual(expect.arrayContaining(["quit", "copy", "paste", "undo", "selectall", "minimize"]));
  await octave.quit();
});

test("a hidden window shuts down its core when its runner disappears", async ({ lab }) => {
  test.skip(process.platform === "win32", "Requires a Unix shell");
  const launch = { ...lab.settings("lost-runner"), hidden: true };
  const events = () => readDiagnostics(join(launch.profile.root, "logs")).map(({ name }) => name);
  const runner = spawn("/bin/sh", ["-c", 'export OCTAVE_RUNNER_PID=$$; "$1" "$2" & wait', "runner", electronPath({ hidden: true }), join(lab.run.build, "main.js")], {
    env: launchEnvironment(launch),
    stdio: "ignore",
  });
  const pid = runner.pid!;
  let children: number[] = [];
  try {
    await expect.poll(events, { timeout: 20_000 }).toContain("window.ready");
    await wait(2_500); // Stay open through a full launcher check.
    expect(events()).not.toContain("app.stopping");
    children = processTree(pid).slice(1);
    expect(children.length).toBeGreaterThan(0);
    runner.kill("SIGKILL");
    await expectGone(children);
    expect(events()).toContain("core.closed");
  } finally {
    if (runner.exitCode === null && !runner.killed) runner.kill();
    for (const child of children) if (isAlive(child)) process.kill(child, "SIGTERM");
  }
});
