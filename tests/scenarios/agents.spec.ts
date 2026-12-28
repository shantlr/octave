import { join } from "node:path";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { repositoryRoot } from "../../tools/launch.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { choose } from "../support/select.ts";

/** Recordings of real agents. They go through the same connection as a live one, without a process or a network. */
const agents = { mode: "replay", recordings: join(repositoryRoot, "packages/agent-acp/recordings") } as const;
const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codex: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };

type Page = { octave: OctaveBridge };
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Page).octave.getWorkspace());
const submit = (octave: Instance, submissionId: string, text: string, selection: AgentSelection) =>
  octave.page.evaluate(([discussionId, id, message, choice]) => (globalThis as unknown as Page).octave.submitMessage(discussionId, id, message, choice), [fixtureIds.diagnostics, submissionId, text, selection] as const);
const lastRun = async (octave: Instance) => {
  const newest = octave.startedRuns().at(-1);
  return (await workspace(octave)).runs.find(({ id }) => id === newest);
};

async function check(octave: Instance) {
  await octave.page.evaluate(() => (globalThis as unknown as Page).octave.refreshCatalog());
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 10_000 }).toEqual(["available", "available"]);
}

test("opening, reloading and looking at history contact no agent", async ({ lab }) => {
  const first = await lab.open("quiet", { agents });
  const contacts = async (octave: Instance) => {
    const { prompts, refreshes } = await octave.controlAgent({ type: "stats" });
    return { prompts, refreshes };
  };
  // The sample submission of the scenario went to the script.
  expect((await workspace(first)).runs).toHaveLength(1);
  await first.page.reload();
  await first.row("Octave", "Agent diagnostics").click();
  expect(await contacts(first)).toEqual({ prompts: 0, refreshes: 0 });
  expect(await submit(first, "s0", "Read the note", claude)).toEqual({ status: "rejected", reason: "backend-unavailable" });

  await check(first);
  expect(await submit(first, "s1", "Read the note", claude)).toMatchObject({ status: "accepted" });
  await expect.poll(async () => (await lastRun(first))?.status).toBe("completed");
  expect(await contacts(first)).toEqual({ prompts: 1, refreshes: 2 });
  await first.quit();

  // The choice of a real agent is saved now, and its history too.
  const again = await lab.open("quiet", { agents });
  await again.page.reload();
  await again.row("Octave", "Agent diagnostics").click();
  await expect(again.reply.last()).toContainText("newest first");
  expect(await contacts(again)).toEqual({ prompts: 0, refreshes: 0 });
  await again.quit();
});

test("a new discussion asks again about an agent that was not available", async ({ lab }) => {
  const octave = await lab.open("asks-again", { agents });
  await octave.page.evaluate((agent) => (globalThis as unknown as Page).octave.saveDefaultAgent(agent), claude);
  await octave.page.locator(".new-discussion").click();
  await octave.page.getByLabel("First message").fill("Read the note");
  await expect(octave.page.getByRole("button", { name: "Create and send" })).toBeVisible({ timeout: 10_000 });
  await octave.page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  expect(await octave.controlAgent({ type: "stats" })).toMatchObject({ prompts: 1, refreshes: 2 });
  await octave.quit();
});

test("both agents answer in one discussion, ask once and can be stopped", async ({ lab }) => {
  const octave = await lab.open("recorded", { agents });
  await octave.row("Octave", "Agent diagnostics").click();
  await check(octave);

  await submit(octave, "s1", "This needs a permission", claude);
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("waiting");
  await expect(octave.permission).toContainText("Fetch https://example.com");
  await octave.permission.getByRole("button", { name: "Allow once" }).click();
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  await expect(octave.reply.last()).toContainText("Example Domain");
  await expect(octave.permission.locator("summary")).toContainText("Allowed once");
  await expect(octave.permission.locator("code")).toBeHidden();
  await expect(octave.page.locator(".permission ~ .reply")).toContainText(["Example Domain"]);
  const summary = octave.permission.locator("summary");
  // Simulate a multi-screen command without changing the recorded agent response.
  await octave.permission.locator("code").evaluate((code) => { code.style.minHeight = "200vh"; });
  const before = await summary.boundingBox();
  await summary.click();
  await expect(octave.permission.locator("code")).toBeVisible();
  await summary.evaluate((element) => new Promise<void>((resolve) => element.ownerDocument.defaultView!.requestAnimationFrame(() => setTimeout(resolve))));
  expect((await summary.boundingBox())!.y).toBeCloseTo(before!.y, 0);
  await summary.click();

  await submit(octave, "s2", "Read the note", codex);
  await expect.poll(async () => (await lastRun(octave))?.status, { timeout: 15_000 }).toBe("completed");
  expect(await lastRun(octave)).toMatchObject({ agent: codex, effectiveAgent: codex, usage: { totalTokens: 24646, costUsd: null } });

  await submit(octave, "s3", "Write something long", claude);
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("streaming");
  await octave.page.evaluate((runId) => (globalThis as unknown as Page).octave.cancelRun(runId), (await lastRun(octave))!.id);
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("cancelled");

  // A recording says nothing about the subscription of the person.
  expect((await workspace(octave)).quotas).toEqual([]);
  expect(octave.diagnostics()).toContainEqual(expect.objectContaining({ name: "adapter.finished", backendId: "codex", startMs: expect.any(Number), firstTextMs: expect.any(Number) }));
  expect(JSON.stringify(octave.diagnostics())).not.toContain("example.com");
  await octave.quit();
});

test("a lost agent in one window leaves the same recording in another window alone", async ({ lab }) => {
  const [a, b] = await Promise.all([lab.open("replay-a", { agents }), lab.open("replay-b", { agents })]);
  await Promise.all([check(a), check(b)]);
  await a.message.fill("Kept in A");
  await Promise.all([submit(a, "same", "Read the note", claude), submit(b, "same", "lose this one", claude)]);
  await expect.poll(async () => (await lastRun(b))?.status, { timeout: 10_000 }).toBe("interrupted");
  await expect.poll(async () => (await lastRun(a))?.status, { timeout: 10_000 }).toBe("completed");
  const replies = (await workspace(a)).entries.filter(({ runId, role }) => runId === "run-same" && role === "agent");
  expect(replies.map(({ text }) => text)).toEqual(["The sidebar shows two projects, and each one lists its open discussions with the newest first."]);
  await expect(a.message).toHaveValue("Kept in A");
  await Promise.all([a.quit(), b.quit()]);
});

test("an automated test can never use a real agent", async ({ lab }) => {
  const refused = lab.openAndWait(lab.settings("live", { agents: { mode: "live" } }));
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("The agent setting is not valid");
});

test("the walkthrough: from an empty profile to both agents, by hand", async ({ lab }) => {
  const octave = await lab.open("walkthrough", { scenario: "empty", agents });
  const { page } = octave;
  const send = async (text: string) => {
    await octave.message.fill(text);
    await octave.message.press("ControlOrMeta+Enter");
  };
  const chooseAgent = async (agent: string, model: string) => {
    await expect(page.locator("dialog")).toHaveCount(0); // The project editor has the same fields until it has faded out.
    await page.getByRole("button", { name: "Agent for this discussion" }).click();
    await choose(page, "Agent", agent);
    await choose(page, "Model", { value: model });
    await page.keyboard.press("Escape");
  };
  await page.getByRole("button", { name: "Create your first project" }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Octave");
  await page.keyboard.press("Enter");

  await chooseAgent("Claude Code", "haiku");
  await send("This needs a permission");
  await octave.permission.getByRole("button", { name: "Allow once" }).click({ timeout: 10_000 });
  await expect(octave.reply.last()).toContainText("Example Domain", { timeout: 10_000 });

  await chooseAgent("Codex", "gpt-6-luna");
  await send("Read the note");
  await expect(octave.reply.last()).toContainText("newest first", { timeout: 15_000 });

  await page.getByRole("button", { name: "New discussion" }).click();
  await page.getByRole("button", { name: "Create discussion", exact: true }).click();
  await chooseAgent("Claude Code", "haiku");
  await send("Write something long");
  await expect(octave.reply.last()).toContainText("sidebar", { ignoreCase: true, timeout: 10_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  await octave.quit();

  const again = await lab.open("walkthrough", { scenario: "empty", agents });
  await again.row("Octave", "Write something long").click();
  await expect(again.page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  const { prompts, refreshes } = await again.controlAgent({ type: "stats" });
  expect({ prompts, refreshes }).toEqual({ prompts: 0, refreshes: 0 });
  await again.quit();
});
