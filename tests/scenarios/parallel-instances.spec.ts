import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutRequest, checkoutRun, expect, test, type Instance } from "../support/lab.ts";
import { listeners } from "../support/processes.ts";

const checkout = "Passenger types";
const diagnostics = "Agent diagnostics";
const stepsUntilRequest = 6;

const openDiagnostics = (octave: Instance) => octave.row("Octave", diagnostics).click();
const openCheckout = (octave: Instance) => octave.row("OES", checkout).click();

/** Answers past the window, as a stale window would. */
const answerDirectly = (octave: Instance) =>
  octave.page.evaluate(
    ([runId, requestId]) =>
      (globalThis as unknown as { octave: { answerRequest(run: string, request: string, decision: string): Promise<unknown> } }).octave.answerRequest(runId!, requestId!, "allow"),
    [checkoutRun, checkoutRequest],
  );

test("two instances and a daily stand-in are separate, and a second launch cannot write", async ({ lab }) => {
  const [a, b, daily] = await Promise.all([lab.open("a"), lab.open("b"), lab.open("daily")]);
  const all = [a, b, daily];
  const sentinel = join(daily.launch.profile.root, "downloads", "sentinel.txt");
  writeFileSync(sentinel, "daily");
  await openDiagnostics(daily);
  await daily.message.fill("Daily draft");

  const pids = all.flatMap((octave) => octave.pids());
  expect(new Set(pids).size).toBe(pids.length);

  // Electron itself must have accepted the folders, not only received them.
  for (const octave of all) {
    const paths = await octave.app.evaluate(({ app }) => (["userData", "sessionData", "logs", "temp", "downloads", "crashDumps"] as const).map((name) => app.getPath(name)));
    for (const path of paths) expect(path.startsWith(`${octave.launch.profile.root}/`), path).toBe(true);
  }

  const second = lab.openAndWait({ ...a.launch, launchId: "second" });
  expect(second.status).toBe(0);
  expect(second.stderr).toContain("already open for profile a");
  await expect.poll(() => a.diagnostics().filter(({ name }) => name === "app.second-launch").length).toBe(1);
  expect(a.diagnostics().filter(({ name }) => name === "core.ready")).toHaveLength(1);
  expect(a.diagnostics().filter(({ name }) => name === "window.opened")).toHaveLength(1);

  await openDiagnostics(a);
  await a.message.fill("Still usable");
  await Promise.all([a.quit(), b.quit()]);

  await expect(daily.message).toHaveValue("Daily draft");
  await daily.quit();
  const reopened = await lab.open("daily");
  await openDiagnostics(reopened);
  await expect(reopened.message).toHaveValue("Daily draft");
  expect(readFileSync(sentinel, "utf8")).toBe("daily");
  await reopened.quit();
});

test("the same discussion keeps a different draft in each profile", async ({ lab }) => {
  const open = () => Promise.all([lab.open("a"), lab.open("b")]);
  const first = await open();
  for (const octave of first) {
    await openDiagnostics(octave);
    await octave.message.fill(`Draft of ${octave.profileId}`);
    await openCheckout(octave);
    await octave.message.fill(`Checkout draft of ${octave.profileId}`);
  }
  await Promise.all(first.map((octave) => octave.quit()));

  const second = await open();
  for (const octave of second) {
    await expect(octave.message).toHaveValue(`Checkout draft of ${octave.profileId}`);
    await openDiagnostics(octave);
    await expect(octave.message).toHaveValue(`Draft of ${octave.profileId}`);
  }
  await Promise.all(second.map((octave) => octave.quit()));
});

test("a crash of B during a reply leaves A streaming, and B recovers without sending again", async ({ lab }) => {
  const [a, b] = await Promise.all([lab.open("a"), lab.open("b", { scenario: "interrupted-agent" })]);
  await openDiagnostics(b);
  await b.message.fill("Typed just before the crash");
  await openCheckout(b);
  await b.deliver(stepsUntilRequest);
  await expect(b.permission).toBeVisible();
  await expect(b.row("OES", "Passenger types")).toContainText("Question");
  await expect(a.row("OES", "Passenger types")).not.toContainText("Question");
  expect(await answerDirectly(a)).toEqual({ status: "rejected", reason: "unknown-request" });
  const partialReply = await b.reply.innerText();

  await a.deliver();
  await b.crash();
  await a.deliver();
  await expect(a.reply).toHaveText("Checkout needs to know the passenger type before it shows a price. Existing fixtures have no type,");

  const recovered = await lab.open("b", { scenario: "interrupted-agent" });
  await expect(recovered.page.getByText("Interrupted before the reply was finished")).toBeVisible();
  await expect(recovered.reply).toHaveText(partialReply);
  await expect(recovered.permission).toContainText("Expired");
  await expect(recovered.permission.getByRole("button")).toHaveCount(0);
  expect(await answerDirectly(recovered)).toEqual({ status: "rejected", reason: "expired" });
  expect(await recovered.controlAgent({ type: "stats" })).toMatchObject({ connections: 0, answers: 0 });
  await openDiagnostics(recovered);
  await expect(recovered.message).toHaveValue("Typed just before the crash");

  await a.deliver(stepsUntilRequest - 2);
  await a.permission.getByRole("button", { name: "Deny" }).click();
  await expect(a.permission).toContainText("Denied");
  await a.deliver(2);
  await expect(a.reply.last()).toContainText("leave the fixtures alone");
  await a.page.reload();
  await expect(a.page.locator(".reply + .permission.resolved + .reply")).toContainText("leave the fixtures alone");
  await Promise.all([a.quit(), recovered.quit()]);
});

test("background replies keep the draft, the cursor and the focus", async ({ lab }) => {
  const octave = await lab.open("focus");
  await openDiagnostics(octave);
  await octave.message.fill("One three");
  await octave.message.evaluate((element) => (element as unknown as { setSelectionRange(start: number, end: number): void }).setSelectionRange(4, 4));

  await octave.deliver();
  await expect(octave.row("OES", checkout)).toContainText("Working");
  await octave.page.keyboard.type("two ");
  await octave.deliver(stepsUntilRequest - 1);
  await expect(octave.row("OES", "Passenger types")).toContainText("Question");
  await octave.page.keyboard.type("and ");

  await expect(octave.message).toHaveValue("One two and three");
  await expect(octave.message).toBeFocused();
  await expect(octave.page.getByRole("heading", { level: 1 })).toHaveText(diagnostics);
  await octave.quit();
});

test("a shared discussion is one discussion, and its request expires once", async ({ lab }) => {
  const octave = await lab.open("shared");
  await openCheckout(octave);
  await octave.message.fill("Written from OES");
  await openDiagnostics(octave);
  await octave.row("Octave", checkout).click();
  await expect(octave.message).toHaveValue("Written from OES");

  await octave.deliver(stepsUntilRequest);
  await expect(octave.row("OES", checkout)).toContainText("Question");
  await expect(octave.row("Octave", checkout)).toContainText("Question");
  const reply = await octave.reply.innerText();

  await octave.controlAgent({ type: "replay-last", runId: checkoutRun });
  await octave.controlAgent({ type: "disconnect", runId: checkoutRun });
  await octave.controlAgent({ type: "replay-last", runId: checkoutRun });
  await expect(octave.permission).toHaveCount(1);
  await expect(octave.permission).toContainText("Expired");
  await expect(octave.row("OES", checkout)).not.toContainText("Question");
  await expect(octave.row("Octave", checkout)).not.toContainText("Question");
  await expect(octave.reply).toHaveText(reply);
  expect(await answerDirectly(octave)).toEqual({ status: "rejected", reason: "expired" });
  expect(await octave.controlAgent({ type: "stats" })).toMatchObject({ connections: 1, answers: 0 });
  await octave.quit();
});

test("a sent message gets one run, and its draft is gone after a restart", async ({ lab }) => {
  const octave = await lab.open("send");
  await openDiagnostics(octave);
  await octave.message.fill("Keep fifty events");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.message).toHaveValue("");
  await expect(octave.page.getByText("Keep fifty events")).toHaveCount(1);
  expect(await octave.controlAgent({ type: "stats" })).toMatchObject({ connections: 2 });
  await octave.quit();

  const again = await lab.open("send");
  await openDiagnostics(again);
  await expect(again.message).toHaveValue("");
  await expect(again.page.getByText("Keep fifty events")).toHaveCount(1);
  expect(await again.controlAgent({ type: "stats" })).toMatchObject({ connections: 0 });
  await again.quit();
});

test("a run continues while its window is closed", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "Closing the last window quits the app outside macOS");
  const octave = await lab.open("window");
  await octave.deliver();
  await octave.page.close();
  await octave.deliver();

  const reopened = octave.app.waitForEvent("window");
  await octave.app.evaluate(({ app }) => void app.emit("activate"));
  octave.page = await reopened;
  await octave.deliver();
  await expect(octave.reply).toHaveText("Checkout needs to know the passenger type before it shows a price. Existing fixtures have no type, so I'd treat a missing type as an adult.");
  expect(await octave.controlAgent({ type: "stats" })).toMatchObject({ connections: 1, answers: 0 });
  await octave.quit();
});

test("shutting down twice leaves no process, listener or mixed log", async ({ lab }) => {
  for (const round of [1, 2]) {
    const instances = await Promise.all([lab.open("a"), lab.open("b"), lab.open("daily")]);
    if (round === 1) await Promise.all(instances.map((octave) => octave.deliver(2)));
    // Playwright opens two ports in the main process. Octave itself must not open any.
    for (const octave of instances) expect(listeners(octave.pids().filter((pid) => pid !== octave.pid))).toEqual([]);
    await Promise.all(instances.map((octave) => octave.quit()));

    for (const octave of instances) {
      const events = octave.diagnostics();
      expect(new Set(events.map(({ profileId }) => profileId))).toEqual(new Set([octave.profileId]));
      expect(new Set(events.map(({ launchId }) => launchId)).size).toBe(round);
      expect(events.filter(({ name }) => name === "core.stopped")).toHaveLength(round);
    }
  }
});
