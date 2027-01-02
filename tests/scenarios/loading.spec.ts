import { emptyBrief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { holdAnswers } from "../support/answers.ts";
import { expect, test, type Instance } from "../support/lab.ts";

type Window = { octave: OctaveBridge };

const placeholder = (octave: Instance) => octave.page.locator(".not-loaded");
const loads = async (gate: Awaited<ReturnType<typeof holdAnswers>>) => (await gate.asked("discussion.get")).map(({ discussionId }) => discussionId);

/** Two more sessions with a brief, which are not on screen after the next start. */
async function prepare(octave: Instance) {
  await octave.page.evaluate(async ({ projectId, brief }) => {
    const { octave: bridge } = globalThis as unknown as Window;
    for (const [id, title] of [["talk-price", "Show the price"], ["talk-total", "Show the total"]] as const) {
      await bridge.createDiscussion(id, projectId, title);
      await bridge.saveBrief(id, { ...brief, goal: `${title} in the currency of the customer.` });
      await bridge.ideas.save(`idea-${id}`, projectId, `${title} on paper as well`, { discussionId: id, entryId: null, quote: "", start: null });
    }
  }, { projectId: fixtureIds.octave, brief: emptyBrief });
  await octave.openRow("Octave", "Show the price");
  await expect(octave.row("Octave", "Show the price")).toHaveAttribute("aria-current", "true");
}

test("a session loads when it is opened and once, and a failure offers another try", async ({ lab }) => {
  const first = await lab.open("loading");
  await prepare(first);
  await first.quit();

  const octave = await lab.open("loading");
  const { page } = octave;
  await expect(octave.row("Octave", "Show the price")).toHaveAttribute("aria-current", "true");
  await expect(octave.message).toBeVisible();
  const gate = await holdAnswers(octave);

  await test.step("until the answer is there, the sidebar works and says which one comes", async () => {
    await gate.set(["discussion.get"]);
    await octave.openRow("Octave", "Show the total");
    await expect(octave.row("Octave", "Show the total")).toHaveAttribute("aria-current", "true");
    await expect(placeholder(octave).getByRole("status")).toHaveText("Loading…");
    await page.waitForTimeout(500);
    await octave.screenshot("loading-session");
    await octave.openRow("Octave", "Show the price");
    await expect(octave.message).toBeVisible();
    await octave.openRow("Octave", "Show the total");
    await gate.set([]);
    await expect(octave.message).toBeVisible();
    await expect(placeholder(octave)).toHaveCount(0);
    expect(await loads(gate)).toEqual(["talk-total"]);
  });

  await test.step("a failure keeps everything else usable", async () => {
    await gate.set([], ["discussion.get"]);
    await octave.openRow("Octave", "Agent diagnostics");
    await expect(placeholder(octave).getByRole("alert")).toHaveText("This discussion could not be loaded. Everything is still saved.");
    await octave.screenshot("loading-session-failed");
    await placeholder(octave).getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => gate.refused("discussion.get")).toBe(2);
    await expect(placeholder(octave).getByRole("alert")).toBeVisible();
    await gate.set([]);
    await placeholder(octave).getByRole("button", { name: "Try again" }).click();
    await expect(octave.message).toHaveValue("Keep the last few events before a disconnect, ");
  });

  await test.step("going back and forth asks for nothing again", async () => {
    const before = await loads(gate);
    for (const title of ["Show the price", "Show the total", "Agent diagnostics"]) {
      await octave.openRow("Octave", title);
      await expect(octave.row("Octave", title)).toHaveAttribute("aria-current", "true");
      await expect(octave.message).toBeVisible();
    }
    expect(await loads(gate)).toEqual(before);
    expect(await gate.asked("workspace.get", "ideas.get", "history.topics", "history.get")).toEqual([]);
  });
  await octave.quit();
});

test("Ideas and History ask only for what they show", async ({ lab }) => {
  const first = await lab.open("pages");
  await prepare(first);
  await first.quit();

  const octave = await lab.open("pages");
  const { page } = octave;
  await expect(octave.message).toBeVisible();
  const gate = await holdAnswers(octave);

  await test.step("the idea from this session is known with Ideas closed", async () => {
    await expect(page.getByRole("button", { name: "Linked idea", exact: true })).toBeVisible();
    expect(await gate.asked("ideas.get")).toEqual([]);
  });

  const ideas = page.getByRole("dialog", { name: "Ideas", exact: true });
  const open = page.getByRole("button", { name: "Octave ideas", exact: true });
  const opacity = () => ideas.evaluate((dialog: any) => dialog.ownerDocument.defaultView.getComputedStyle(dialog).opacity as string);

  await test.step("Ideas that could not be loaded offer another try, and Escape leaves", async () => {
    await gate.set([], ["ideas.get"]);
    await open.click();
    await expect(ideas.getByRole("alert")).toHaveText("These ideas could not be loaded. Everything is still saved.");
    await expect.poll(opacity).toBe("1");
    await octave.screenshot("loading-ideas-failed");
    await page.keyboard.press("Escape");
    await expect(ideas).toHaveCount(0);
  });

  await test.step("slow ones fill the frame that is there, and only those of the project are asked for", async () => {
    await gate.set(["ideas.get"]);
    await open.click();
    await ideas.getByRole("button", { name: "Try again" }).click();
    await expect(ideas.getByRole("status")).toHaveText("Loading…");
    await page.waitForTimeout(500);
    await octave.screenshot("loading-ideas");
    // Every change of the dialogs on screen, to see that the frame never fades in again.
    await page.evaluate(() => {
      const { document, getComputedStyle, requestAnimationFrame } = globalThis as any;
      const seen: string[] = [];
      Object.assign(globalThis, { seen });
      const watch = () => {
        seen.push([...document.querySelectorAll("dialog[open]")].map((dialog: any) => getComputedStyle(dialog).opacity).join());
        if (seen.length < 30) requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    });
    await gate.set([]);
    await expect(ideas.locator(".idea-row", { hasText: "Show the price on paper as well" })).toBeVisible();
    await expect(ideas.locator(".idea-row", { hasText: "Show the total on paper as well" })).toBeVisible();
    await expect(ideas.getByRole("searchbox", { name: "Search ideas" })).toBeFocused();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen.length)).toBe(30);
    expect(new Set(await page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen))).toEqual(new Set(["1"]));
    expect(await gate.asked("ideas.get")).toEqual([{ type: "ideas.get", projectId: fixtureIds.octave }, { type: "ideas.get", projectId: fixtureIds.octave }]);
    await page.keyboard.press("Escape");
    await expect(ideas).toHaveCount(0);
    await open.click();
    await expect(ideas.locator(".idea-row").first()).toBeVisible();
    expect(await gate.asked("ideas.get")).toHaveLength(2);
    await page.keyboard.press("Escape");
    await expect(ideas).toHaveCount(0);
  });

  await test.step("History reads one line for each closed session, and messages when one is opened", async () => {
    await page.evaluate(() => (globalThis as unknown as Window).octave.closeDiscussion("talk-total"));
    await octave.openRow("Octave", "Show the price");
    await page.getByRole("button", { name: "Octave", exact: true }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const row = page.locator('[data-session="talk-total"]');
    await expect(row).toContainText("Show the total in the currency of the customer.");
    expect(await gate.asked("history.topics")).toEqual([{ type: "history.topics", discussionIds: ["talk-total"] }]);
    expect(await gate.asked("history.get", "history.search", "discussion.get")).toEqual([]);
    await row.click();
    await expect.poll(async () => (await gate.asked("history.get")).length).toBe(1);
  });
  await octave.quit();
});

test("the sidebar knows an experiment in a session that nobody opened", async ({ lab }) => {
  const first = await lab.open("outlines");
  await prepare(first);
  await first.page.evaluate(async (brief) => {
    const outcome = (id: string, title: string, requires: string[]) => ({ id, title, document: title, requires, mockups: [] });
    await (globalThis as unknown as Window).octave.saveBrief("talk-total", { ...brief, plan: { branch: "main", outcomes: [
      { ...outcome("trial", "Compare the currencies", []), type: "experiment" }, outcome("total", "Round the total", ["trial"]),
    ] } });
  }, emptyBrief);
  await first.quit();

  const octave = await lab.open("outlines");
  const { page } = octave;
  await expect(octave.message).toBeVisible();
  const gate = await holdAnswers(octave);
  await page.locator('.session-toggle[aria-description="Show the total"]').click();
  const draft = (title: string) => page.locator(".draft-brief").filter({ hasText: title });
  await expect(draft("Compare the currencies").locator('[data-icon="experiment"]')).toBeVisible();
  await expect(draft("Round the total").locator('[data-icon="brief"]')).toBeVisible();
  expect(await loads(gate)).toEqual([]);
  await octave.screenshot("loading-experiment");
  await octave.quit();
});
