import { join } from "node:path";
import { channels, type AgentSelection, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Page } from "@playwright/test";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { playAlone } from "../support/self-playing.ts";
import { StandInAgents } from "../support/stand-ins.ts";

type Window = { octave: OctaveBridge };

/** Played agents. "ask" brings a question, "hold" keeps them working, and anything else gets a reply. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.onAgent = (agent) => void (async () => {
      const text = () => ("starts" in agent ? agent.starts : agent.received)[0]?.text;
      while (text() === undefined) await new Promise((resolve) => setTimeout(resolve, 20).unref());
      if (!/\bhold\b/.test(text()!)) playAlone(agent, /\bask\b/.test(text()!) ? 700 : 10);
    })();
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

const samples: [string, ...string[]][] = [
  ["Atlas", "Map labels", "Saved routes"], ["Beacon", "Email digest", "Delivery logs"], ["Canopy", "Shared collections", "Invite flow"],
  ["Field Notes", "Offline drafts", "Sync indicators"], ["Harbor", "Release notes", "Build queue"], ["Lumen", "Contrast audit", "Color tokens"],
  ["Meridian", "Calendar view", "Time zones"], ["Orbit", "Search history", "Quick filters"], ["Papertrail", "Receipts", "Invoice layout"],
];
const eight = ["Map labels", "Saved routes", "Email digest", "Delivery logs", "Shared collections", "Invite flow", "Offline drafts", "Sync indicators"];
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };

/** Projects and sessions have folders that are named after their IDs. */
const idOf = (title: string) => title.toLowerCase().replaceAll(/\W+/g, "-");

/** Only these projects. Nobody has written anything in them yet. */
async function addProjects({ page }: Instance, projects = samples) {
  const sessions = projects.map(([name, ...titles]) => ({ projectId: idOf(name), name, titles: titles.map((title) => ({ id: idOf(title), title: title.trim() })) }));
  await page.evaluate(async ([projects, sample]) => {
    const { octave } = globalThis as unknown as Window;
    const colors = ["#7463bc", "#327f92", "#39816f", "#b25d43", "#5b71ae"];
    for (const [index, { projectId, name, titles }] of projects.entries()) {
      await octave.createProject({ id: projectId, name, color: colors[index % 5]!, agentOverride: null }, `${projectId}-first`);
      for (const { id, title } of titles.toReversed()) {
        await octave.createDiscussion(id, projectId);
        await octave.renameDiscussion(id, title);
      }
      await octave.closeDiscussion(`${projectId}-first`);
    }
    await octave.closeDiscussion(sample);
  }, [sessions, fixtureIds.diagnostics] as const);
}

const recent = (page: Page) => page.getByRole("region", { name: "Recent sessions" });
const toggle = (page: Page) => recent(page).getByRole("button", { name: /^Recent sessions/ });
const titles = (page: Page) => page.locator(".recent-list .title > span:first-child");
const shortcut = (page: Page, title: string) => page.locator(".recent-list .discussion").filter({ has: page.getByText(title, { exact: true }) });
const shot = (page: Page, name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/recent-${name}.png`, animations: "disabled" });
const draft = ({ page }: Instance, titles: string[], text = "An idea") => page.evaluate(async ([ids, text]) => {
  for (const id of ids) await (globalThis as unknown as Window).octave.saveDraft(id, text);
}, [titles.map(idOf), text] as const);
const scrolled = (page: Page, list: string) => page.locator(list).evaluate((element: any) => element.scrollTop);
const resizeWindow = ({ app }: Instance, width: number, height: number) => app.evaluate(({ BrowserWindow }, [width, height]) =>
  BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(width!, height!), [width, height]);

test("a draft in a ninth session takes the row of the one left alone the longest, and nothing else moves", async ({ lab }) => {
  const octave = await lab.open("recent-drafts");
  const { page } = octave;
  await addProjects(octave);
  // The sample message was not written by a person.
  await expect(titles(page)).toHaveCount(0);
  await draft(octave, eight);
  await expect(titles(page)).toHaveText(eight);

  await test.step("opening a session, an empty composer and blanks change nothing", async () => {
    await octave.openRow("Papertrail", "Receipts");
    await octave.message.click();
    await page.keyboard.type("  ");
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Window).octave.getDraft("receipts"))).toMatchObject({ text: "  " });
    await octave.openRow("Orbit", "Quick filters");
    await expect(titles(page)).toHaveText(eight);
  });

  const replaced = ["Receipts", ...eight.slice(1)];
  await test.step("a draft brings it in, and survives a switch", async () => {
    await octave.openRow("Papertrail", "Receipts");
    await octave.message.fill("Scan them in the evening");
    await expect(titles(page)).toHaveText(replaced);
    await expect(shortcut(page, "Receipts")).toHaveAttribute("aria-current", "true");
    await shot(page, "draft");
    for (const title of ["Delivery logs", "Invite flow", "Delivery logs", "Receipts"]) {
      await shortcut(page, title).click();
      await expect(shortcut(page, title)).toHaveAttribute("aria-current", "true");
      await expect(titles(page)).toHaveText(replaced);
    }
    await expect(octave.message).toHaveValue("Scan them in the evening");
  });

  await test.step("a failed send keeps the draft, and a sent one keeps the row", async () => {
    await octave.app.evaluate(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, command: { type: string }) => unknown> })._invokeHandlers;
      const original = handlers.get(channel)!;
      handlers.set(channel, (event, command) => {
        if (command.type !== "message.submit") return original(event, command);
        handlers.set(channel, original);
        throw new Error("Refused by the test");
      });
    }, channels.command);
    await octave.message.fill("Scan them in the morning");
    await octave.message.press("ControlOrMeta+Enter");
    await expect(page.getByText(/could not confirm|try again|not sent/i).first()).toBeVisible();
    await expect(octave.message).toHaveValue("Scan them in the morning");
    await octave.message.press("ControlOrMeta+Enter");
    await expect(octave.message).toHaveValue("");
    await expect(shortcut(page, "Receipts").locator('[data-status="Working"]')).toBeVisible();
    await expect(titles(page)).toHaveText(replaced);
  });

  await test.step("a draft outlives its shortcut, and the rows outlive a restart", async () => {
    await expect(titles(page).filter({ hasText: "Map labels" })).toHaveCount(0);
    await octave.openRow("Atlas", "Map labels");
    await expect(octave.message).toHaveValue("An idea");
    await octave.quit();
    const again = await lab.open("recent-drafts");
    await expect(titles(again.page)).toHaveText(replaced);
  });
});

test("Recent sessions clips stationary rows in sync with the chevron", async ({ lab }) => {
  const octave = await lab.open("recent-motion");
  const { page } = octave;
  await addProjects(octave);
  await resizeWindow(octave, 1000, 700);
  await page.locator(".sidebar").evaluate((sidebar: any) => { sidebar.style.width = "311px"; });
  await draft(octave, eight);
  await expect(titles(page)).toHaveCount(8);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  const frame = (time?: number) => page.evaluate((time) => {
    const { document, getComputedStyle, DOMMatrix } = globalThis as any;
    const clip = document.querySelector(".recent-reveal");
    const arrow = document.querySelector(".recent-toggle svg");
    const row = clip.querySelector(".discussion");
    if (time !== undefined) {
      for (const element of [clip, arrow]) {
        const [animation] = element.getAnimations();
        animation.pause();
        animation.currentTime = time;
      }
    }
    const box = row.getBoundingClientRect();
    const matrix = new DOMMatrix(getComputedStyle(arrow).transform);
    return {
      height: clip.getBoundingClientRect().height,
      projects: document.querySelector(".project-area").getBoundingClientRect().top,
      angle: Math.acos(Math.max(-1, Math.min(1, matrix.a))) / Math.PI,
      row: [box.top, box.height, box.width, row.querySelector(".title").getBoundingClientRect().top, clip.firstElementChild.clientHeight],
    };
  }, time);
  const open = await frame();
  const start = () => toggle(page).evaluate(async (button: any) => {
    button.click();
    await Promise.resolve();
    return button.parentElement.getAnimations({ subtree: true }).map((animation: any) => {
      animation.pause();
      return animation.effect.getTiming().duration;
    });
  });
  const capture = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/recent-${name}.png`, animations: "allow" });

  for (const direction of ["closing", "opening"]) {
    expect(await start()).toEqual([240, 240]);
    for (const time of [0, 1, 60, 120, 239]) {
      const current = await frame(time);
      const progress = current.height / open.height;
      expect(current.row).toEqual(open.row);
      expect(current.projects - current.height).toBeCloseTo(open.projects - open.height, 1);
      expect(current.angle).toBeCloseTo(progress, 2);
      const elapsed = direction === "opening" ? progress : 1 - progress;
      if (time <= 1) expect(elapsed).toBeLessThan(0.01);
      if (time === 239) expect(elapsed).toBeGreaterThan(0.99);
      if (time === 60) {
        expect(elapsed).toBeCloseTo(0.409, 2);
        await capture(direction);
      }
    }
    await recent(page).evaluate((section: any) => section.getAnimations({ subtree: true }).forEach((animation: any) => animation.finish()));
    expect((await frame()).height).toBe(direction === "closing" ? 0 : open.height);
  }

  await start();
  const partial = await frame(60);
  await start();
  expect((await frame(0)).height).toBeCloseTo(partial.height, 1);
  await recent(page).evaluate((section: any) => section.getAnimations({ subtree: true }).forEach((animation: any) => animation.play()));
  await expect.poll(() => frame()).toEqual(open);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle(page).click();
  expect((await frame()).height).toBe(0);
  const first = shortcut(page, "Map labels");
  await first.evaluate((row: any) => row.focus());
  await expect(first).not.toBeFocused();
  expect(await first.evaluate((row: any) => {
    const { left, top } = row.getBoundingClientRect();
    return row.contains(row.ownerDocument.elementFromPoint(left + 10, top + 10));
  })).toBe(false);
  await toggle(page).click();
  expect(await frame()).toEqual(open);
});

test("the list keeps whole rows within its share of the sidebar, and folds from one button", async ({ lab }) => {
  const octave = await lab.open("recent-layout");
  const { page } = octave;
  await addProjects(octave);
  await draft(octave, eight.slice(0, 2));
  await expect(titles(page)).toHaveCount(2);

  /** The list against the room for both lists, and what its edges cut. */
  const measure = () => page.evaluate(() => {
    const { document } = globalThis as any;
    const list = document.querySelector(".recent-list");
    const { top, bottom, height } = list.getBoundingClientRect();
    const space = document.querySelector(".session-lists").getBoundingClientRect().height - document.querySelector(".recent-toggle").getBoundingClientRect().height;
    const rows = [...list.querySelectorAll(".discussion")].map((row: any) => row.getBoundingClientRect());
    return { share: height / space, height, cut: rows.filter((row) => (row.top < top - 0.5 && row.bottom > top + 0.5) || (row.top < bottom - 0.5 && row.bottom > bottom + 0.5)).length };
  });
  expect((await measure()).height).toBe(96);
  await shot(page, "two");
  await draft(octave, eight);
  await expect(titles(page)).toHaveText(eight);

  for (const [width, height] of [[1340, 840], [1000, 700], [760, 480]] as const) {
    await test.step(`in a window of ${width} × ${height}`, async () => {
      await resizeWindow(octave, width, height);
      await expect.poll(async () => page.evaluate(() => (globalThis as any).innerHeight)).toBe(height);
      for (const sidebar of [200, 246, 315, 420]) {
        await page.locator(".sidebar").evaluate((element: any, width) => { element.style.width = `${width}px`; }, sidebar);
        const { share, cut, height: list } = await measure();
        expect(share).toBeLessThanOrEqual(0.45);
        expect(list).toBeGreaterThanOrEqual(48);
        expect(cut).toBe(0);
        // Nothing sticks out to the side, in either list.
        expect(await page.evaluate(() => {
          const { document } = globalThis as any;
          const { left, right } = document.querySelector(".sidebar").getBoundingClientRect();
          return [...document.querySelectorAll(".recent-list :is(.title, small, svg), .project-heading :is(.tile, .project-toggle svg)")].filter((part: any) => {
            const box = part.getBoundingClientRect();
            return box.width === 0 || box.left < left || box.right > right;
          }).length;
        })).toBe(0);
        if (height === 840) await shot(page, `width-${sidebar}`);
      }
    });
  }
  await resizeWindow(octave, 1000, 700);
  await page.locator(".sidebar").evaluate((element: any) => { element.style.width = "246px"; });

  await test.step("each list scrolls for itself, and settles on whole rows", async () => {
    await page.locator(".projects").hover();
    await page.mouse.wheel(0, 120);
    await expect.poll(() => scrolled(page, ".projects")).toBeGreaterThan(50);
    await expect.poll(async () => { const now = await scrolled(page, ".projects"); await page.waitForTimeout(150); return now === await scrolled(page, ".projects"); }).toBe(true);
    const projects = await scrolled(page, ".projects");
    await page.locator(".recent-list").hover();
    await page.mouse.wheel(0, 70);
    await expect.poll(() => scrolled(page, ".recent-list")).toBeGreaterThan(0);
    await expect.poll(async () => (await measure()).cut).toBe(0);
    await page.mouse.wheel(0, 3000);
    await expect(titles(page).last()).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await measure()).cut).toBe(0);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(200);
    expect(await scrolled(page, ".projects")).toBe(projects);
    await shot(page, "scrolled");
  });

  await test.step("the heading folds the list with the keyboard, and it opens at the selected session", async () => {
    await shortcut(page, "Sync indicators").click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await toggle(page).focus();
    await page.keyboard.press("Enter");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".recent-reveal")).toBeHidden();
    await shot(page, "folded");
    await page.keyboard.press("Space");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(shortcut(page, "Sync indicators")).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await measure()).cut).toBe(0);
    await page.keyboard.press("Tab");
    await expect(shortcut(page, "Map labels")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(shortcut(page, "Saved routes")).toBeFocused();
    await shot(page, "focus");
  });

  await test.step("a shortcut opens its session while the project is folded", async () => {
    await page.getByRole("button", { name: "Toggle Atlas" }).click();
    await shortcut(page, "Map labels").click();
    await expect(page.locator(".discussion-header")).toContainText("Map labels");
    await expect(page.getByRole("button", { name: "Toggle Atlas" })).toHaveAttribute("aria-expanded", "false");
  });
});

test("statuses match the projects, and other sessions that wait come below the recent ones", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const octave = await lab.open("recent-statuses", { agents: agents.access });
  const { app, page } = octave;
  // The space only gives the second one an ID of its own.
  await addProjects(octave, [...samples, ["Tide", "Receipts "]]);
  const repository = createRepository(join(lab.root, "beacon"), { "README.md": "# Beacon\n" });
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] }); }, repository);
  await page.evaluate(async () => {
    const { octave } = globalThis as unknown as Window;
    await octave.refreshCatalog();
    const chosen = await octave.review.chooseRepository();
    if (chosen.status === "found") await octave.review.saveRepositories("beacon", [chosen.path]);
  });
  await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as Window).octave.getWorkspace()).catalog.backends.filter(({ kind, availability }) => kind === "live" && availability.status === "available").length), { timeout: 15_000 }).toBe(2);
  const send = async (title: string, text: string) => {
    const id = idOf(title);
    const result = await page.evaluate(([id, text, agent]) => (globalThis as unknown as Window).octave.submitMessage(id, `${id}-${text.replaceAll(" ", "-")}`, text, agent), [id, text, codex] as const);
    expect(result).toMatchObject({ status: "accepted" });
  };
  await octave.openRow("Meridian", "Time zones");
  const implementationId = await page.evaluate(async (selection) => {
    const { octave } = globalThis as unknown as Window;
    const repositoryId = (await octave.getWorkspace()).repositories[0]!.id;
    const look = await octave.implementations.look(repositoryId);
    if (look.status !== "found") throw Error("Missing test repository");
    const { ref, commit } = look.base.branches[0]!;
    await octave.implementations.launch({ launchId: "logs", repositoryId, baseRef: ref, targetRef: ref, base: commit, selection, setupCommand: null, source: { type: "goal", goal: "Rotate the logs", discussionId: null } });
    return (await octave.getWorkspace()).implementations[0]!.discussionId;
  }, codex);
  // Nobody has written to it yet, so it only waits once it has replied.
  await expect(shortcut(page, "Rotate the logs").locator('[data-status="New"]')).toBeVisible({ timeout: 20_000 });
  await expect(toggle(page)).toHaveText("Recent sessions1 more needs you");

  await send("Quick filters", "Tell me");
  await send("Shared collections", "ask");
  await send("Map labels", "Tell me");
  await send("Sync indicators", "hold");
  await draft(octave, ["Contrast audit", "Calendar view", "Receipts", "Receipts "]);
  await send("Offline drafts", "ask");
  await send(implementationId, "hold");
  const shown = ["Offline drafts", "Rotate the logs", "Map labels", "Sync indicators", "Contrast audit", "Calendar view", "Receipts", "Receipts"];
  await expect(titles(page)).toHaveCount(10, { timeout: 20_000 });
  await expect(titles(page).first()).toHaveText("Offline drafts");
  expect((await titles(page).allTextContents()).slice(0, 8)).toEqual(shown);
  expect((await titles(page).allTextContents()).slice(8).toSorted()).toEqual(["Quick filters", "Shared collections"]);
  await expect(toggle(page)).toHaveText("Recent sessions2 more need you");
  await expect(toggle(page).getByRole("button")).toHaveCount(0);

  await test.step("the same session looks the same in both lists", async () => {
    await expect(shortcut(page, "Offline drafts").locator("small")).toHaveText("Question", { timeout: 20_000 });
    await expect(shortcut(page, "Map labels").locator("small")).toHaveText("New", { timeout: 20_000 });
    for (const [project, title, status, icon] of [["Field Notes", "Offline drafts", "Question", "discussion"], ["Atlas", "Map labels", "New", "discussion"], ["Field Notes", "Sync indicators", "Working", "discussion"], ["Beacon", "Rotate the logs", "Working", "implementation"]] as const) {
      const look = (row: ReturnType<typeof shortcut>) => row.evaluate((element: any) => {
        const style = (part: any) => { const { color, backgroundColor, fontSize, fontWeight, padding, borderRadius } = part.ownerDocument.defaultView.getComputedStyle(part); return { color, backgroundColor, fontSize, fontWeight, padding, borderRadius }; };
        const small = element.querySelector("small");
        return { status: small.dataset.status, badge: style(small), title: style(element.querySelector(".title")), icons: [...element.querySelectorAll("svg")].map((icon: any) => [icon.dataset.icon, icon.clientWidth, style(icon).color]), logo: element.querySelector(".agent-logo")?.alt, left: element.querySelector("svg").getBoundingClientRect().left };
      });
      const inRecent = await look(shortcut(page, title));
      expect(inRecent).toEqual(await look(octave.row(project, title)));
      expect(inRecent).toMatchObject({ status });
      expect(inRecent.icons[0]![0]).toBe(icon);
      if (status === "Working") expect(inRecent.logo).toBe("Codex");
    }
    await resizeWindow(octave, 1340, 1000);
    for (const width of [200, 246, 315]) {
      await page.locator(".sidebar").evaluate((element: any, width) => { element.style.width = `${width}px`; }, width);
      // The count stays whole.
      expect(await page.locator(".recent-toggle > span").evaluateAll((parts: any[]) => parts.every((part) => part.scrollWidth <= part.clientWidth))).toBe(true);
      await page.locator(".recent-list").evaluate((list: any) => { list.scrollTop = 0; });
      await page.mouse.move(900, 500);
      await shot(page, `statuses-${width}`);
    }
  });

  await test.step("the same title is told apart by its project", async () => {
    await expect(shortcut(page, "Receipts").locator(".project-name")).toHaveText(["Papertrail", "Tide"]);
  });

  await test.step("a linked session has one shortcut, with its home project", async () => {
    await page.evaluate(() => (globalThis as unknown as Window).octave.linkDiscussion("map-labels", ["lumen", "orbit"]));
    await expect(octave.row("Lumen", "Map labels")).toBeVisible();
    await expect(shortcut(page, "Map labels")).toHaveCount(1);
    await expect(shortcut(page, "Map labels").locator(".project-name")).toHaveText("Atlas");
  });

  await test.step("reading clears an alert below the recent ones, and moves none of them", async () => {
    await shortcut(page, "Quick filters").click();
    await expect(page.locator(".discussion-header")).toContainText("Quick filters");
    await expect(shortcut(page, "Quick filters")).toHaveCount(0);
    await expect(toggle(page)).toHaveText("Recent sessions1 more needs you");
    await expect(titles(page)).toHaveText([...shown, "Shared collections"]);
  });

  await test.step("an answered question works on while another session is open, and then has news", async () => {
    await shortcut(page, "Offline drafts").click();
    await expect(octave.permission).toBeVisible();
    await shot(page, "question");
    await octave.permission.getByRole("button", { name: /^Allow/ }).first().click();
    await shortcut(page, "Calendar view").click();
    await expect(shortcut(page, "Offline drafts").locator("small")).toHaveAttribute("data-status", "Working");
    await expect(shortcut(page, "Offline drafts").locator("small")).toHaveText("New", { timeout: 20_000 });
    await expect(shortcut(page, "Calendar view")).toHaveAttribute("aria-current", "true");
    await expect(titles(page)).toHaveText([...shown, "Shared collections"]);
    await shot(page, "answered");
  });

  await test.step("an answer below the recent ones brings the session in, and what it replaces still waits", async () => {
    await shortcut(page, "Shared collections").click();
    await octave.permission.getByRole("button", { name: /^Allow/ }).first().click();
    // Nobody has read its reply yet.
    await expect(titles(page)).toHaveText([...shown.map((title) => title === "Map labels" ? "Shared collections" : title), "Map labels"]);
    await expect(toggle(page)).toHaveText("Recent sessions1 more needs you");
    await shortcut(page, "Map labels").click();
    await expect(toggle(page)).toHaveText("Recent sessions");
    await expect(page.locator(".recent-waiting")).toHaveCount(0);
    await expect(titles(page)).toHaveCount(8);
  });
});
