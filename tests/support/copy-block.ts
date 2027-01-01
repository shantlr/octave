import { expect, type Instance } from "./lab.ts";

const commands = "cat .node-version\ncommand -v node\nnode -v\ncommand -v pnpm\npnpm -v";
const intro = "The runner now selects the project's Node and pnpm versions automatically when you open a new shell.";
const instructions = "Before continuing, run these commands from the repository root in a fresh shell, without modifying PATH or manually selecting any tools.";
const report = "Report the exact output. We expect Node 22.23.2 and pnpm 11.25.0.";
const last = "Don't install anything, apply workarounds, or change any files yet. I want to verify that automatic tool selection works.";
const more = "if true; then\n  echo " + "sample".repeat(40) + "\nfi";
const fence = (text: string) => "```sh\n" + text + "\n```";
const parts = [intro, instructions, commands, report, last, more];
export const copyReply = "Send this to **Runner setup**:\n\n" + parts.map(part => part === commands || part === more ? fence(part) : part).join("\n\n").replace(/^/gm, "> ") + "\n\nOnce it replies, I can inspect the results.";

export async function checkCopy({ app, page }: Instance, session: string) {
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = () => Promise.reject(new Error("Clipboard unavailable"));
  });
  const reply = page.getByTestId("reply-text").filter({ hasText: intro });
  await expect(reply).toContainText("Once it replies");
  const quote = reply.getByRole("button", { name: "Copy quote" });
  const code = reply.getByRole("button", { name: "Copy code" });
  const capture = (state: string) => reply.screenshot({ scale: "css", path: `test-reports/screenshots/copy-${session}-${state}.png` });
  await page.mouse.move(0, 0);
  await expect(quote).toHaveCSS("opacity", "0.65");
  await capture("idle");
  await quote.hover();
  await expect(quote).toHaveCSS("opacity", "1");
  await capture("hover");
  await quote.click();
  await expect(page.getByText("Could not copy. Try again.")).toBeVisible();
  await expect(quote).toHaveAttribute("data-status", "failed");
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text: string) => {
      Object.assign(globalThis, { copied: text });
      return Promise.resolve();
    };
  });
  const copied = () => app.evaluate(() => (globalThis as unknown as { copied: string }).copied);
  await quote.press("Enter");
  await expect.poll(copied).toBe(parts.join("\n\n"));
  await expect(page.getByText("Quote copied")).toBeVisible();
  await capture("copied");
  await code.first().click();
  await expect.poll(copied).toBe(commands);
  await expect(page.getByText("Code copied")).toBeVisible();
  await expect(page.getByText("Quote copied")).toBeHidden();
  const pre = reply.locator("pre").last();
  await pre.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  expect(await pre.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await page.mouse.move(0, 0);
  await code.last().press("Space");
  await expect(code.last()).toHaveCSS("opacity", "1");
  await expect.poll(copied).toBe(more);
  await quote.click();
  await expect.poll(copied).toBe(parts.join("\n\n"));
}
