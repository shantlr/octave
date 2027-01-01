import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { sampleSelection } from "../../packages/core/src/sample-catalog.ts";
import { Store } from "../../packages/core/src/store.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";

type Window = { octave: OctaveBridge };

const filler = (count: number, topic: string) => Array.from({ length: count }, (_, turn) => [`${topic} question ${turn + 1}`, `${topic} answer ${turn + 1}. ${"The list stays as it was. ".repeat(6)}`]).flat();
const links = [
  "Where did we land on pinning projects? I want to keep the sidebar short.",
  "The last proposal in [Pinned projects](#session-pins) keeps your favorites at the top. Everything else stays in recent order.\n\nThere’s a related decision in [Recent sessions](#session-recent) about what happens when you reopen an older discussion. An [earlier draft](#session-missing) is gone. The work is in [the implementation](#session-work).",
  "Would opening a pinned project change its position?",
  "It would stay where you put it. Only unpinned projects would move as you work.",
];
const samples = {
  // Three batches and a few more.
  pins: { title: "Pinned projects", talk: [...filler(97, "Pin"), "Can I reorder them?", "Yes. Drag a pinned project to change its place.", "Keep the order stable when I open a project. What happens when I unpin it?", "Pinned projects keep their manual order. Unpinning returns a project to its place by last activity. If it’s the last pin, the group disappears."] },
  recent: { title: "Recent sessions", talk: ["Can we shorten the list of sessions?", "Show the five most recent sessions first. See [Pinned projects](#session-pins).", "Does reopening count as activity?", "Yes. A reopened session moves to the top of Recents. Existing pins stay in place."] },
  talk: { title: "Project navigation", talk: [...filler(5, "Early"), ...links, ...filler(5, "Late")] },
  work: { title: "Build the navigation", talk: [...filler(5, "Early"), ...links, ...filler(5, "Late")] },
};

/** Two sessions with the same links, and what they lead to. Written while Octave is closed. */
async function openWithLinks(lab: Lab) {
  const first = await lab.open("links");
  await first.quit();
  const path = join(first.launch.profile.root, "data", "octave.db");
  const store = new Store(path);
  for (const [id, { title, talk }] of Object.entries(samples)) {
    store.addDiscussion({ id, title, isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: null, agent: null });
    for (let at = 0; at < talk.length; at += 2) {
      const runId = `run-${id}-${at}`;
      store.addRun({ id: runId, discussionId: id, submissionId: `s-${id}-${at}`, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
      store.addEntry({ id: `${runId}-request`, discussionId: id, runId, role: "user", text: talk[at]! });
      store.addEntry({ id: `${runId}-reply`, discussionId: id, runId, role: "agent", text: talk[at + 1]! });
    }
  }
  store.setClosedAt("recent", new Date().toISOString());
  store.close();
  const database = new DatabaseSync(path);
  database.prepare("INSERT INTO project_repositories(id, project_id, path, position) VALUES ('sample', ?, 'sample', 1)").run(fixtureIds.octave);
  const scope = { type: "brief", revisionId: "brief-work", number: 1, title: samples.work.title, markdown: "# Build the navigation\n\n## Goal\n\nKeep favorite projects within reach.\n" };
  database.prepare(`INSERT INTO implementations(id, launch_id, request, discussion_id, planning_discussion_id, repository_id, scope, base_ref, agent, created_at, base, status, setup_state)
    VALUES ('work-1', 'launch-1', '{}', 'work', 'talk', 'sample', ?, 'refs/heads/main', ?, ?, 'abc', 'started', 'none')`).run(JSON.stringify(scope), JSON.stringify(sampleSelection), new Date().toISOString());
  database.close();

  const octave = await lab.open("links");
  const { app, page } = octave;
  await app.evaluate(({ ipcMain }) => {
    const channel = "octave:command";
    const original = (ipcMain as any)._invokeHandlers.get(channel);
    const reads = { asked: [] as string[], mode: "pass", waiting: [] as (() => void)[] };
    Object.assign(globalThis, { reads });
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, command) => {
      if (command.type === "history.firstPrompt") reads.asked.push(`prompt ${command.discussionId}`);
      if (command.type !== "history.get") return original(event, command);
      reads.asked.push(`${command.discussionId} ${command.before === null ? "newest" : "older"}`);
      if (reads.mode === "fail") throw new Error("Refused by the test");
      if (reads.mode === "pass") return original(event, command);
      return new Promise((resolve) => reads.waiting.push(() => resolve(original(event, command))));
    });
  });
  const reads = (mode?: "pass" | "hold" | "fail") => app.evaluate((_, mode) => {
    const { reads } = globalThis as unknown as { reads: { asked: string[]; mode: string } };
    if (mode) reads.mode = mode;
    return reads.asked;
  }, mode);
  /** Answers one that was held, in any order. */
  const answer = (index: number) => app.evaluate((_, index) => (globalThis as unknown as { reads: { waiting: (() => void)[] } }).reads.waiting[index]!(), index);
  const pane = page.getByRole("complementary", { name: "Session preview" });
  return {
    octave, page, reads, answer, pane,
    link: (name: string) => page.locator(".conversation").getByRole("link", { name }),
    transcript: pane.getByRole("region", { name: /^Transcript of/ }),
    turns: pane.locator("article"),
    openButton: pane.getByRole("button", { name: "Open discussion" }),
    shot: async (name: string) => {
      await page.mouse.move(2, 2);
      await page.screenshot({ path: `test-reports/screenshots/linked-session-${name}.png`, animations: "disabled", scale: "css" });
    },
  };
}

const resize = ({ app }: Instance, width: number, height: number) => app.evaluate(({ BrowserWindow }, [width, height]) =>
  BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(width!, height!), [width, height]);
const placeOf = (locator: ReturnType<Instance["page"]["locator"]>) => locator.evaluate((element) => element.getBoundingClientRect().top);
/** Away from both ends of the messages, and settled, because scrolling hides a tooltip. */
const bring = async (octave: Instance, link: ReturnType<Instance["page"]["locator"]>) => {
  await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await octave.page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
};
const fromEnd = (locator: ReturnType<Instance["page"]["locator"]>) => locator.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

test("a link shows its session beside a discussion and an implementation, and leaves both as they were", async ({ lab }) => {
  const { octave, page, reads, pane, link, transcript, turns, openButton, shot } = await openWithLinks(lab);
  await resize(octave, 1340, 840);
  for (const [name, { title }] of [["discussion", samples.talk], ["implementation", samples.work]] as const) await test.step(name, async () => {
    await octave.openRow("Octave", title);
    await octave.message.fill("What if I unpin the current project?");
    await bring(octave, link("Pinned projects"));
    await page.waitForTimeout(300);
    const before = (await reads()).length;
    const place = await placeOf(link("Pinned projects"));
    // The first block in view. Below it, a narrower column wraps differently.
    const reading = (await page.getByTestId("thread").evaluateHandle((thread) => [...thread.querySelectorAll(".bubble, .markdown > *")].find((block) => block.getBoundingClientRect().top >= thread.getBoundingClientRect().top)!)).asElement()!;
    const readingAt = (await reading.boundingBox())!.y;

    await link("Pinned projects").hover();
    await expect(page.getByRole("tooltip")).toContainText("Pin question 1");
    expect((await reads()).slice(before)).toEqual(["prompt pins"]);

    await link("Pinned projects").click();
    await expect(turns).toHaveCount(30);
    await paneSettled(page);
    await expect(openButton).toBeFocused();
    await expect(pane.getByRole("heading", { name: "Pinned projects" })).toBeVisible();
    await expect(turns.last()).toContainText("the group disappears");
    expect(await fromEnd(transcript)).toBeLessThan(2);
    await expect(transcript.getByRole("textbox")).toHaveCount(0);
    expect(Math.abs((await reading.boundingBox())!.y - readingAt)).toBeLessThanOrEqual(1);
    await shot(name);
    // Only the newest batch, however long it stays open.
    await page.waitForTimeout(300);
    expect((await reads()).slice(before)).toEqual(["prompt pins", "pins newest"]);
    await expect(octave.message).toHaveValue("What if I unpin the current project?");

    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(link("Pinned projects")).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    expect(Math.abs(await placeOf(link("Pinned projects")) - place)).toBeLessThanOrEqual(1);
    await expect(octave.message).toHaveValue("What if I unpin the current project?");
  });

  await test.step("an implementation starts with its brief", async () => {
    await octave.openRow("Octave", samples.talk.title);
    await bring(octave, link("the implementation"));
    await link("the implementation").click();
    await expect(pane.getByText("Implementation session")).toBeVisible();
    await expect(transcript).toContainText("Keep favorite projects within reach.");
    await expect.poll(() => fromEnd(transcript)).toBeLessThan(2);
    await transcript.evaluate((element) => { element.scrollTop = 0; });
    await shot("of-implementation");
    await page.keyboard.press("Escape");
  });

  await test.step("× and Escape close the whole pane, also after another one", async () => {
    await octave.openRow("Octave", samples.talk.title);
    for (const close of ["button", "Escape"]) {
      await page.getByRole("button", { name: "Brief", exact: true }).click();
      await paneSettled(page);
      await link("Recent sessions").click();
      await expect(pane).toBeVisible();
      if (close === "Escape") await octave.message.press("Escape");
      else await pane.getByRole("button", { name: "Close session preview" }).click();
      await expect(page.locator(".right-pane")).toHaveCount(0);
    }
    // Someone who was writing goes on writing.
    await expect(octave.message).toBeFocused();
  });
  await octave.quit();
});

test("older messages come in batches, never move what is being read, and can be tried again", async ({ lab }) => {
  const { octave, page, reads, answer, link, transcript, turns, pane, shot } = await openWithLinks(lab);
  await resize(octave, 1340, 840);
  await octave.openRow("Octave", samples.talk.title);
  await link("Pinned projects").click();
  await expect(turns).toHaveCount(30);
  await paneSettled(page);
  const older = async () => (await reads()).filter((read) => read === "pins older").length;
  const marker = pane.getByRole("status");
  await expect(marker).toHaveText("Scroll up for older messages");
  const up = async () => {
    await transcript.hover();
    await transcript.evaluate((element) => { element.scrollTop = 260; });
    await page.waitForTimeout(50);
    for (let step = 0; step < 4; step += 1) await page.mouse.wheel(0, -30);
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBeLessThan(200);
  };

  await test.step("the key to the top brings one batch, and not all of them", async () => {
    await transcript.focus();
    await page.keyboard.press("Home");
    await expect(turns).toHaveCount(60);
    await page.waitForTimeout(600);
    await expect(turns).toHaveCount(60);
    expect(await older()).toBe(1);
  });

  await test.step("one request at a time", async () => {
    await reads("hold");
    await up();
    await expect(marker).toHaveText("Loading older messages…");
    await shot("loading-older");
    expect(await older()).toBe(2);
    const reading = (await turns.nth(1).elementHandle())!;
    const place = (await reading.boundingBox())!.y;
    await answer(0);
    await expect(turns).toHaveCount(90);
    expect(Math.abs((await reading.boundingBox())!.y - place)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(200);
    expect(await older()).toBe(2);
  });

  await test.step("a failure keeps the messages and waits for the button", async () => {
    await reads("fail");
    await up();
    const alert = pane.getByRole("alert");
    await expect(alert).toContainText("The older messages could not be loaded.");
    expect(await older()).toBe(3);
    await expect(turns).toHaveCount(90);
    await transcript.evaluate((element) => { element.scrollTop = 0; });
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(200);
    expect(await older()).toBe(3);
    await shot("older-failed");
    await reads("pass");
    const reading = (await turns.nth(0).elementHandle())!;
    const place = (await reading.boundingBox())!.y;
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(turns).toHaveCount(samples.pins.talk.length / 2);
    expect(Math.abs((await reading.boundingBox())!.y - place)).toBeLessThanOrEqual(1);
    await expect(transcript).toBeFocused();
  });

  await test.step("it ends at the beginning", async () => {
    await page.keyboard.press("Home");
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(marker).toHaveText("Beginning of discussion");
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(200);
    expect(await older()).toBe(4);
    await shot("beginning");
  });
  await octave.quit();
});

test("a late answer belongs to its own link, and never opens a closed pane", async ({ lab }) => {
  const { octave, page, reads, answer, link, turns, pane, transcript, shot } = await openWithLinks(lab);
  await resize(octave, 1340, 840);
  await octave.openRow("Octave", samples.talk.title);
  await reads("hold");
  await link("Pinned projects").click();
  await link("Recent sessions").click();
  await expect(pane.getByRole("heading", { level: 2 })).toHaveText("Recent sessions");
  await expect(pane.getByRole("status")).toHaveText("Loading messages…");
  await answer(1);
  await expect(turns).toHaveCount(2);
  await answer(0);
  await page.waitForTimeout(200);
  await expect(turns).toHaveCount(2);
  await expect(transcript).toContainText("Show the five most recent sessions first.");
  await expect(link("Recent sessions")).toHaveAttribute("data-previewed", "true");
  await expect(link("Pinned projects")).not.toHaveAttribute("data-previewed");
  await shot("closed");

  await test.step("a link in the preview follows on, and closing still leads back to the discussion", async () => {
    await transcript.getByRole("link", { name: "Pinned projects" }).click();
    await expect(pane.getByRole("heading", { level: 2 })).toHaveText("Pinned projects");
    await expect(turns).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(link("Recent sessions")).toBeFocused();
    await answer(2);
    await page.waitForTimeout(200);
    await expect(page.locator(".right-pane")).toHaveCount(0);
  });

  await test.step("the first batch can be tried again", async () => {
    await reads("fail");
    await link("Recent sessions").click();
    await expect(pane.getByRole("alert")).toContainText("The messages could not be loaded.");
    await reads("pass");
    await pane.getByRole("button", { name: "Try again" }).click();
    await expect(turns).toHaveCount(2);
  });
  await octave.quit();
});

test("the keyboard previews and opens a session, also in a narrow window, and a missing one leads nowhere", async ({ lab }) => {
  const { octave, page, link, pane, openButton, transcript, turns, shot } = await openWithLinks(lab);
  await octave.openRow("Octave", samples.talk.title);
  await octave.message.fill("What if I unpin the current project?");
  for (const [width, height] of [[1000, 700], [760, 480]] as const) await test.step(`in a window of ${width} × ${height}`, async () => {
    await resize(octave, width, height);
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
    await octave.message.focus();
    await bring(octave, link("Recent sessions"));
    await link("Recent sessions").focus();
    await expect(page.getByRole("tooltip")).toContainText("Closed");
    await page.keyboard.press("Enter");
    await expect(turns).toHaveCount(2);
    await paneSettled(page);
    await expect(openButton).toBeFocused();
    await expect(pane.getByText("Closed", { exact: true })).toBeVisible();
    await expect(openButton).toBeInViewport({ ratio: 1 });
    expect((await transcript.boundingBox())!.height).toBeGreaterThan(60);
    const [side, composer] = [(await pane.boundingBox())!, (await page.locator(".composer").boundingBox())!];
    expect(side.y + side.height).toBeLessThanOrEqual(composer.y);
    await page.keyboard.press("Shift+Tab");
    await expect(transcript.getByRole("link")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(transcript).toBeFocused();
    await shot(`narrow-${width}`);
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(link("Recent sessions")).toBeFocused();
  });

  await test.step("a missing session", async () => {
    await resize(octave, 1340, 840);
    await bring(octave, link("earlier draft"));
    await link("earlier draft").click();
    await expect(page.getByRole("tooltip")).toHaveText("Session unavailable");
    await page.screenshot({ path: "test-reports/screenshots/linked-session-unavailable.png", animations: "disabled", scale: "css" });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await expect(page.locator(".discussion-header")).toContainText(samples.talk.title);
  });

  await test.step("opening leaves the discussion, and the preview is still there on the way back", async () => {
    await link("Recent sessions").focus();
    await page.keyboard.press("Enter");
    await expect(openButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".discussion-header")).toContainText("Recent sessions");
    await expect(octave.row("Octave", "Recent sessions").first()).toBeVisible();
    expect(await page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).discussions.find(({ id }) => id === "recent")!.closedAt)).toBeNull();
    await octave.openRow("Octave", samples.talk.title);
    await expect(octave.message).toHaveValue("What if I unpin the current project?");
    await expect(pane.getByRole("heading", { level: 2 })).toHaveText("Recent sessions");
    await expect(openButton).not.toBeFocused();
  });
  await octave.quit();
});
