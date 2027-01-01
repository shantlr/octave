import { expect, test, type Instance } from "../support/lab.ts";

async function answer(app: Instance, send: () => Promise<void>, changes: Record<string,string>) {
  const prior = await app.controlAgent({ type: "set-next-draft", steps: [
    { type: "text", text: JSON.stringify({ reply: "Which issues should I include?", choices: ["Only unresolved issues", "All issues"], changes }) }, { type: "completed" },
  ] });
  await send();
  const stats = () => app.controlAgent({ type: "stats" });
  await expect.poll(async () => (await stats()).lastDraftRun).not.toBe(prior.lastDraftRun);
  const { lastDraftRun, lastDraftPrompt } = await stats();
  for (let i = 0; i < 2; i++) await app.controlAgent({ type: "deliver", runId: lastDraftRun! });
  return lastDraftPrompt;
}

test("Octie templates use isolated source context and independent project settings", async ({ lab }) => {
  const app = await lab.open("octies");
  const { page } = app;
  await page.setViewportSize({ width: 1047, height: 600 });
  const shot = (state: string) => page.screenshot({ path: "test-reports/screenshots/octies-" + state + ".png", animations: "disabled", scale: "css" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const row = page.getByRole("region", { name: "Octave", exact: true }).locator(".session-row").filter({ hasText: "Passenger types" }).first();
  await row.hover();
  await row.locator(".session-more").click();
  await shot("menu");
  await button("Create Octie template").click();
  const prompt = await answer(app, () => button("Skip").click(), { name: "Scout", role: "Issue finder", instructions: "Find recurring issues.", read: "Recent discussions", result: "A short report with links" });
  expect(prompt).toContain("Some fares depend");
  expect(prompt).toContain("Use the source session alone");
  await expect(page.getByLabel("Octie name", { exact: true })).toHaveValue("Scout");
  const field = page.getByLabel("Instructions", { exact: true });
  await shot("conversation");
  await field.fill("Only unresolved issues.");
  await page.locator(".oct-row").filter({ hasText: "Instructions" }).getByText("Ask Octave").click();
  await page.getByLabel("Template message").fill("Focus on navigation");
  await answer(app, () => button("Send ⌘↵").click(), { instructions: "Find navigation issues.", name: "Wrong" });
  await expect(button("Accept replacement")).toBeVisible();
  await expect(field).toHaveValue("Only unresolved issues.");
  await shot("draft");
  await button("Accept replacement").click();
  await expect(field).toHaveValue("Find navigation issues.");
  await button("Weekends").click();
  await shot("schedule");
  await button("Save template").click();
  await expect(page.locator(".oct-item")).toBeVisible();
  await shot("templates");
  await page.setViewportSize({ width:800, height:600 });
  await shot("sidebar");
  await page.setViewportSize({ width:1047, height:600 });
  await page.locator(".oct-item").filter({ hasText: "Unassigned" }).click();
  await expect(button("Weekends")).toHaveAttribute("aria-pressed","true");
  await shot("library");
  await button("Assign to project").click();
  await expect(button("Save changes")).toBeVisible();
  await button("Octave menu").click();
  await page.getByRole("region", { name: "Octave", exact: true }).getByText("Octies", { exact: true }).click();
  await page.locator(".oct-item").filter({ hasText: "Scout" }).click();
  await shot("project");
  await button("Selected days").click();
  await button("Mon").click();
  await button("Save changes").or(button("Assign to project")).click();
  await expect(button("Save changes")).toBeVisible();
  await page.locator(".oct-shortcut").click();
  await button("New template").click();
  await page.getByLabel("Template message").fill("Summarize new ideas");
  await answer(app, () => button("Send ⌘↵").click(), { name: "Fern", instructions: "Summarize new ideas." });
  await expect(field).toHaveValue("Summarize new ideas.");
  await row.locator(".discussion").click();
  await button("Discussion menu").click();
  await button("Create Octie template").click();
  await page.getByLabel("Template message").fill("Focus on missing passenger types");
  const focused = await answer(app, () => button("Send ⌘↵").click(), { instructions: "Flag bookings with missing passenger types." });
  expect(focused).toContain("Some fares depend");
  expect(focused).toContain("Focus on missing passenger types");
  await expect(field).toHaveValue("Flag bookings with missing passenger types.");
});
