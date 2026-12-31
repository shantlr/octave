import { join } from "node:path";
import { channels, type OctaveBridge, type Run } from "@octave/contracts";
import { checkoutRun, expect, test, type Instance } from "../support/lab.ts";
import { expectNear } from "../support/near.ts";

async function capture({ page }: Instance, name: string, ms = 550) {
  const folder = process.env["OCTAVE_SCREENSHOTS"];
  if (!folder) return;
  await page.waitForTimeout(ms);
  await page.screenshot({ path: join(folder, name + ".png"), clip: { x: 0, y: 0, width: 246, height: 60 } });
}

test("Octave follows edits and celebrates a reply once", async ({ lab }) => {
  const octave = await lab.open("logo");
  const { page, message } = octave;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await octave.openRow("Octave", "Agent diagnostics");
  const logo = page.getByRole("button", { name: "Wake Octave" });
  const pose = (name: string) => expect(logo).toHaveAttribute("data-pose", name);
  // The discussion comes with a draft, and Octave looks at that first. Meanwhile it does not wave.
  await pose("curious");
  await pose("idle");
  await expect(logo).toBeInViewport({ ratio: 1 });
  const settings = page.locator(".open-settings");
  const position = await settings.boundingBox();
  await capture(octave, "idle");
  await logo.hover();
  await pose("waving");
  await capture(octave, "wave", 810);
  await message.fill("Explain the sample");
  await pose("curious");
  await capture(octave, "curious", 360);
  /** Below zero, Octave looks to the left. */
  const look = () => logo.evaluate((element) => Number.parseFloat(element.ownerDocument.defaultView!.getComputedStyle(element).getPropertyValue("--x")));
  await message.press("ControlOrMeta+ArrowLeft");
  await expect.poll(look).toBeLessThan(0);
  await message.press("ControlOrMeta+ArrowRight");
  await expect.poll(look).toBeGreaterThan(0);
  await message.press("ControlOrMeta+Enter");
  await pose("working");
  await capture(octave, "working");
  await octave.finishLatest(4);
  await pose("finished");
  await capture(octave, "finished");
  expectNear(await settings.boundingBox(), position);
  await pose("idle");
});

test("working reactions yield to requests, stops and failures", async ({ lab }) => {
  const octave = await lab.open("expressions");
  const { page, app } = octave;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await octave.openRow("Octave", "Passenger types");
  const logo = page.locator(".octave-logo");
  const pose = (name: string) => expect(logo).toHaveAttribute("data-pose", name);
  const mode = (name: string) => expect(logo).toHaveAttribute("data-mode", name);
  const snapshot = await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace());
  const run = snapshot.runs.find((run) => run.id === checkoutRun)!;
  const change = async (patch: Partial<Run>) => {
    await app.evaluate(
      ({ BrowserWindow }, { channel, event }) => {
        BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.send(channel, event);
      },
      { channel: channels.workspaceEvent, event: { type: "run.changed", sequence: ++snapshot.sequence, run: { ...run, ...patch } } },
    );
  };
  await pose("working");
  await change({ status: "cancelled" });
  await pose("idle");
  await page.clock.install();
  await page.evaluate(() => {
    Math.random = () => 0.2;
  });
  await page.mouse.move(100, 300);
  await page.clock.fastForward(59000);
  await page.locator(".sidebar").dispatchEvent("wheel", { deltaY: 20 });
  await page.clock.fastForward(2000);
  await pose("idle");
  for (let i = 0; i < 6; i++) {
    await page.locator(".sidebar").dispatchEvent("wheel", { deltaY: 20 });
    await page.clock.fastForward(200);
  }
  await pose("reading");
  await capture(octave, "reading", 200);
  for (let i = 0; i < 5; i++) {
    await page.locator(".sidebar").dispatchEvent("wheel", { deltaY: 20 });
    await page.clock.fastForward(200);
  }
  await pose("idle");
  await page.clock.fastForward(60001);
  await pose("calm");
  await capture(octave, "doze");
  await page.clock.fastForward(60001);
  await pose("sleep-moon");
  await capture(octave, "sleep");
  await logo.click();
  await pose("stretching");
  await change({ status: "streaming" });
  await pose("working");
  await page.clock.fastForward(90000);
  const activity = [{ id: "1", title: "Check", status: "failed" as const }];
  await change({ activity });
  await page.clock.fastForward(31000);
  await mode("standard");
  await change({ activity: [{ id: "2", title: "Retry", status: "running" }, ...activity] });
  await mode("skeptical");
  await capture(octave, "skeptical", 2200);
  await page.clock.fastForward(5000);
  const check = { id: "one", command: "test", started: 1, ended: 2, exitCode: 1, output: "", afterEntryId: "sample" };
  await change({ checks: [check] });
  await change({ checks: [check, { ...check, id: "two", started: 3, ended: 4, exitCode: 0 }] });
  await mode("eureka");
  await capture(octave, "eureka", 760);
  await page.clock.fastForward(2000);
  await mode("standard");
  await page.clock.fastForward(120001);
  await mode("thought");
  await capture(octave, "thought", 1200);
  await capture(octave, "lookup", 1900);
  await page.clock.fastForward(7000);
  await mode("standard");
  await page.clock.fastForward(350000);
  await mode("overheating");
  await capture(octave, "overheating", 1700);
  await page.clock.fastForward(4500);
  await mode("standard");
  await expect(logo).toHaveClass(/cooling/);
  await capture(octave, "cooling", 550);
  await change({ status: "waiting" });
  await pose("waiting");
  await capture(octave, "waiting");
  await change({ status: "failed" });
  await pose("interrupted");
  await capture(octave, "failed");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await change({ status: "streaming" });
  await pose("working");
  await expect(logo.locator(".dots")).toHaveCSS("opacity", "1");
});
