import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { localRunner } from "../../packages/core/test/support/local-runner.ts";
import { createRepository, write } from "../../packages/core/test/support/repository.ts";
import { checkLargeImages } from "../support/large-images.ts";
import { expect, test, type Lab } from "../support/lab.ts";
import { openReplay } from "../support/replay.ts";

// The file pane with the real worker behind a real SSH server of this Mac. Only the agent is played.

type Window = { octave: OctaveBridge };
type Kind = "discussion" | "implementation";

const total = (where: string) => `import { discountFor } from "./discount";

export function total(booking: Booking) {
  const net = booking.price - discountFor(booking); // ${where}
  return Math.round(net * 100) / 100;
}
`;
const sample = (where: string) => ({
  "src/booking/total.ts": total(where),
  "reports/summary.md": `# Totals ${where}\n`,
  "reports/by-month/january.csv": `booking,before,after\n1002,120.40,${where}\n`,
});

/** The same paths with other contents on both machines. What differs says where it came from. */
async function start(lab: Lab, kind: Kind, media?: string) {
  const runner = await localRunner();
  const source = createRepository(join(lab.root, "source/harbor"), sample("committed"));
  const local = createRepository(join(lab.root, "home/Projects/harbor"), sample("on this Mac"));
  const { project, workspace } = await runner.session("sample", source, { isImplementation: kind === "implementation", files: { "brief/brief.md": "# Totals\n" } });
  await runner.session("other", source, { isImplementation: true });
  const seats = randomBytes(3 * 1024 * 1024);
  write(project, { ...sample("on the runner"), "reports/seats.bin": seats, "reports/long.csv": "x,y\n".repeat(600_000), "README.md": "Project\n" });
  write(workspace, kind === "discussion" ? { "README.md": "Own notes\n" } : {});
  symlinkSync(join(runner.root, "session-other/src/booking/total.ts"), join(project, "reports/shortcut.ts"));

  const reply = media ?? `The total is rounded in \`src/booking/total.ts:4\`, and the same file is \`${project}/src/booking/total.ts\`.

- Everything is in \`reports/\`, with \`reports/summary.md\` and \`reports/seats.bin\`.
- The notes are in \`README.md\`.
- I did not touch \`${runner.root}/session-other/src/booking/total.ts\`, and \`src/booking/gone.ts\` is gone.

All 42 tests pass.`;
  const first = await openReplay(lab, kind, reply, { home: join(lab.root, "home") });
  await first.message.fill("Where is the total rounded?");
  await first.message.press("ControlOrMeta+Enter");
  await expect(first.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({ timeout: 30_000 });
  await expect(first.reply.last()).toContainText("42 tests pass");
  const agents = first.launch.agents!;
  await first.quit();

  const database = new DatabaseSync(join(first.launch.profile.root, "data/octave.db"));
  database.prepare("INSERT INTO project_repositories(id, project_id, path, position) VALUES ('harbor', ?, ?, 1)").run(fixtureIds.octave, local);
  database.exec(`INSERT INTO runner_machines (id, name, host) VALUES ('sample', 'Build server', 'fixture');
    INSERT INTO discussion_runners (discussion, runner, session) VALUES ('${fixtureIds.diagnostics}', 'sample', 'sample');`);
  if (kind === "implementation") {
    database.prepare("INSERT INTO remote_setup(discussion, attempt, confirmed) VALUES (?, 'sample', 1)").run(fixtureIds.diagnostics);
    database.prepare(`INSERT INTO implementations(id, launch_id, request, discussion_id, planning_discussion_id, repository_id, scope, base_ref, agent, created_at, base, status, setup_state, branch)
      VALUES ('work', 'work', '{}', ?, NULL, 'harbor', ?, 'refs/heads/main', '{"backendId":"claude-code","modelId":"haiku","thinkingId":null}', '2026-12-30T10:00:00Z', 'abc', 'started', 'none', 'octave/sample')`)
      .run(fixtureIds.diagnostics, JSON.stringify({ type: "quick-fix", title: "Agent diagnostics", markdown: "# Totals" }));
  }
  database.close();

  const octave = await lab.open(kind, { agents, home: join(lab.root, "home"), sshConfig: runner.config });
  const { page } = octave;
  await octave.openRow("Octave", "Agent diagnostics");
  await expect(octave.reply.last()).toContainText("42 tests pass");
  const pane = page.getByRole("complementary", { name: "File preview" });
  const destination = join(lab.root, "saved");
  await octave.app.evaluate(({ dialog, app }, filePath) => {
    const asked = Object.assign(globalThis, { suggested: [] as string[] }).suggested;
    dialog.showSaveDialog = ((...args: unknown[]) => {
      asked.push((args.at(-1) as { defaultPath: string }).defaultPath.slice(app.getPath("downloads").length + 1));
      return Promise.resolve({ canceled: false, filePath });
    }) as typeof dialog.showSaveDialog;
  }, destination);
  return {
    runner, octave, page, pane, project, workspace, local, seats, destination,
    path: (name: string) => octave.reply.last().getByRole("button", { name, exact: true }),
    content: pane.locator("pre"),
    heading: pane.locator("header strong"),
    problem: pane.getByRole("alert"),
    tree: pane.getByRole("navigation"),
    download: pane.getByRole("button", { name: /^Download/ }),
    shoot: (name: string) => page.screenshot({ path: `test-reports/screenshots/runner-files-${kind}-${name}.png`, animations: "disabled", scale: "css" }),
    suggested: () => octave.app.evaluate(() => (globalThis as unknown as { suggested: string[] }).suggested),
    /** What is open of Octave's own copy, and what stands beside the destination. */
    left: () => [join(octave.launch.profile.root, "tmp/downloads"), lab.root].flatMap((folder) => existsSync(folder) ? readdirSync(folder) : []).filter((name) => /^\.?[0-9a-f]{8}-/.test(name)),
    async close() {
      await octave.quit();
      runner.close();
    },
  };
}
type Opened = Awaited<ReturnType<typeof start>>;

/** In both kinds of sessions. */
async function readLineAndFolder({ page, pane, path, content, heading, tree, project, shoot }: Opened) {
  await test.step("a line of a changed file, by a relative and by a full path", async () => {
    await path("src/booking/total.ts:4").click();
    await expect(pane.locator("mark")).toContainText("// on the runner");
    await expect(pane.locator("mark")).toBeInViewport();
    await expect(pane.getByRole("img", { name: "Runs on Build server" })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Show in Finder" })).toHaveCount(0);
    await page.mouse.move(2, 2);
    await shoot("line");
    await path(`${project}/src/booking/total.ts`).click();
    await expect(content).toContainText("// on the runner");
    await expect(pane.locator("mark")).toHaveCount(0);
  });

  await test.step("a folder, a folder in it, and a file", async () => {
    await path("reports/").click();
    await expect(heading).toHaveText("reports/");
    await tree.getByRole("button", { name: "by-month" }).click();
    await tree.getByRole("button", { name: "january.csv" }).click();
    await expect(content).toContainText("120.40,on the runner");
    await expect(heading).toHaveText("by-month/january.csv");
    await page.mouse.move(2, 2);
    await shoot("folder");
    const files = pane.getByRole("button", { name: "Files", exact: true });
    await files.click();
    await expect(tree).toBeHidden();
    await files.click();
    await expect(tree.getByRole("button", { name: "january.csv" })).toHaveAttribute("aria-current", "true");
  });
}

test("a discussion reads the files of its runner and saves whole copies of them", async ({ lab }) => {
  const opened = await start(lab, "discussion");
  const { runner, page, pane, path, content, problem, tree, download, destination, seats, shoot, octave } = opened;
  await readLineAndFolder(opened);

  await test.step("a file without a preview is saved with every byte", async () => {
    await tree.getByRole("button", { name: "seats.bin" }).click();
    await expect(pane.getByText(/Too large to show/)).toBeVisible();
    writeFileSync(destination, "before");
    await download.click();
    await expect(pane.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect(readFileSync(destination).equals(seats)).toBe(true);
    expect(await opened.suggested()).toEqual(["seats.bin"]);
    // The same file without its folder.
    await path("reports/summary.md").click();
    await expect(content).toContainText("# Totals on the runner");
    await download.click();
    await expect.poll(() => readFileSync(destination, "utf8")).toBe("# Totals on the runner\n");
  });

  await test.step("a download that is cancelled or cut leaves everything as it was", async () => {
    await path("reports/seats.bin").click();
    await expect(pane.getByText(/Too large to show/)).toBeVisible();
    writeFileSync(destination, "before");
    // Long enough to look at it and to stop it: a large file has a connection of its own, which has to be made first.
    runner.network.roundTrip = 1000;
    await download.click();
    await expect(download).toBeDisabled();
    await expect(pane.getByRole("status").filter({ hasText: "Saving" })).toBeVisible();
    await shoot("saving");
    // It belongs to the file, wherever the person looks meanwhile.
    await path("README.md").click();
    await expect(pane.getByRole("button", { name: "Download README.md" })).toHaveCount(0);
    await path("reports/seats.bin").click();
    await expect(download).toBeDisabled();
    await pane.getByRole("button", { name: "Cancel the download of seats.bin" }).click();
    await expect(download).toBeEnabled();
    await expect(pane.getByRole("status").filter({ hasText: /Sav/ })).toHaveCount(0);
    expect(readFileSync(destination, "utf8")).toBe("before");
    await expect(pane.getByText(/Too large to show/)).toBeVisible({ timeout: 20_000 });

    await download.click();
    await expect(pane.getByRole("status").filter({ hasText: "Saving" })).toBeVisible();
    runner.network.isDead = true;
    runner.network.cut();
    await expect(problem).toContainText("Nothing was saved.", { timeout: 30_000 });
    await expect(pane.getByText(/Too large to show/)).toBeVisible();
    await page.mouse.move(2, 2);
    await shoot("download-failed");
    expect(readFileSync(destination, "utf8")).toBe("before");
    expect(opened.left()).toEqual([]);
    runner.network.isDead = false;
    runner.network.roundTrip = 0;
    runner.network.cut();
    await problem.getByRole("button", { name: "Try again" }).click();
    await expect(pane.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect(problem).toHaveCount(0);
    expect(readFileSync(destination).equals(seats)).toBe(true);
    expect(opened.left()).toEqual([]);
  });

  await test.step("a path that two folders of the session have is not guessed", async () => {
    await path("README.md").click();
    await expect(problem).toContainText("both have this path");
    await shoot("ambiguous");
  });
  await opened.close();
  expect(octave.isRunning()).toBe(false);
});

test("an implementation reads only its own checkout, and a lost connection loses neither the path nor the session", async ({ lab }) => {
  const opened = await start(lab, "implementation");
  const { runner, page, pane, path, content, heading, problem, tree, project, shoot, octave } = opened;
  await readLineAndFolder(opened);

  await test.step("each refusal says why", async () => {
    await tree.getByRole("button", { name: "shortcut.ts" }).click();
    await expect(problem).toContainText("not among the files of this session");
    await tree.getByRole("button", { name: "long.csv" }).click();
    await expect(pane.getByText("Too large to show, 2.4 MB.")).toBeVisible();
    await path(`${runner.root}/session-other/src/booking/total.ts`).click();
    await expect(problem).toContainText("not among the files of this session");
    await path("src/booking/gone.ts").click();
    await expect(problem).toContainText("Nothing was found at this path");
    await expect(pane.getByRole("button", { name: /^Download/ })).toHaveCount(0);
    // The agent can still create it.
    write(project, { "src/booking/gone.ts": "export {};\n" });
    await problem.getByRole("button", { name: "Try again" }).click();
    await expect(content).toHaveText("export {};\n");
    await path("README.md").click();
    await expect(content).toHaveText("Project\n");
  });

  await test.step("the connection ends while a file and a folder are read", async () => {
    await path("reports/").click();
    await expect(tree.getByRole("button", { name: "summary.md" })).toBeVisible();
    runner.network.isDead = true;
    await tree.getByRole("button", { name: "summary.md" }).click();
    await tree.getByRole("button", { name: "by-month" }).click();
    await expect(pane.getByRole("status", { name: "Loading file" })).toBeVisible();
    runner.network.cut();
    // Whoever asks again gets no further than a connection that says nothing.
    const cutting = setInterval(() => runner.network.cut(), 300);
    await expect(problem).toHaveCount(2, { timeout: 30_000 });
    clearInterval(cutting);
    await expect(problem.first()).toContainText("The runner did not answer");
    await expect(heading).toHaveText("summary.md");
    await page.mouse.move(2, 2);
    await shoot("failed");
    runner.network.isDead = false;
    runner.network.cut();
    await pane.locator(".folder-content").getByRole("button", { name: "Try again" }).click();
    await expect(content).toContainText("# Totals on the runner");
    await tree.getByRole("button", { name: "Try again" }).click();
    await expect(tree.getByRole("button", { name: "january.csv" })).toBeVisible();
  });

  await test.step("a late answer never takes the place of what is open now", async () => {
    await page.evaluate(async (id) => { await (globalThis as unknown as Window).octave.createDiscussion("second", id, "Other files"); }, fixtureIds.octave);
    runner.network.roundTrip = 800;
    await path("reports/summary.md").click();
    await path("src/booking/total.ts:4").click();
    await expect(pane.locator("mark")).toContainText("// on the runner");
    await path("README.md").click();
    await octave.openRow("Octave", "Other files");
    await expect(pane).toHaveCount(0);
    await octave.openRow("Octave", "Agent diagnostics");
    await expect(content).toHaveText("Project\n");
    await path("reports/summary.md").click();
    await expect(heading).toHaveText("summary.md");
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    // Longer than the answer needs.
    await page.waitForTimeout(2500);
    await expect(pane).toHaveCount(0);
  });
  // What this Mac has at the same paths was there all the time.
  expect(statSync(join(opened.local, "reports/summary.md")).size).toBeGreaterThan(0);
  expect(execFileSync("git", ["status", "--porcelain"], { cwd: opened.local, encoding: "utf8" })).toBe("");
  await opened.close();
});

test("images of a runner load once they are in view, and its videos play", async ({ lab }) => {
  const lines = Array.from({ length: 60 }, (_, index) => `Line ${index + 1} of the report.`).join("\n\n");
  const opened = await start(lab, "discussion", `![First chart](reports/first.png)\n\n${lines}\n\n![Last chart](reports/last.png)\n\nThe recording is \`reports/clip.webm\`, and \`reports/\` has the rest. All 42 tests pass.`);
  const { runner, page, pane, path, problem, project, tree, shoot, octave } = opened;
  const thumbnail = (name: string) => octave.reply.last().getByRole("button", { name: `Enlarge ${name}` });
  const paint = (color: string) => page.evaluate((fill) => {
    const view = globalThis as any;
    const canvas = Object.assign(view.document.createElement("canvas"), { width: 480, height: 200 });
    const context = canvas.getContext("2d");
    context.fillStyle = fill;
    context.fillRect(0, 0, 480, 200);
    return canvas.toDataURL("image/png").split(",")[1] as string;
  }, color);
  // They were not there when the session opened, as after an outage.
  await expect(octave.reply.last().getByText("(image unavailable)").last()).toBeVisible();
  for (const [name, color] of [["first", "#357960"], ["last", "#5945b6"]] as const) write(project, { [`reports/${name}.png`]: Buffer.from(await paint(color), "base64") });
  await page.evaluate(async (id) => { await (globalThis as unknown as Window).octave.createDiscussion("second", id, "Other files"); }, fixtureIds.octave);
  const reopen = async () => {
    await octave.openRow("Octave", "Other files");
    await octave.openRow("Octave", "Agent diagnostics");
  };

  await test.step("only what is on the screen is loaded", async () => {
    await reopen();
    await expect(thumbnail("last.png")).toBeVisible();
    await page.mouse.move(2, 2);
    await shoot("image");
    await page.waitForTimeout(1000);
    await expect(thumbnail("first.png")).toHaveCount(0);
    await octave.reply.last().getByText("Line 1 of the report.").scrollIntoViewIfNeeded();
    await octave.reply.last().getByText("First chart").scrollIntoViewIfNeeded();
    await expect(thumbnail("first.png")).toBeVisible();
  });

  await test.step("it stays with its message, without the runner", async () => {
    runner.network.isDead = true;
    await reopen();
    await expect(thumbnail("last.png")).toBeVisible();
    runner.network.isDead = false;
    runner.network.cut();
  });

  const clip = await page.evaluate(async () => {
    const view = globalThis as any;
    const canvas = Object.assign(view.document.createElement("canvas"), { width: 640, height: 360 });
    const context = canvas.getContext("2d");
    const recorder = new view.MediaRecorder(canvas.captureStream(12), { mimeType: "video/webm;codecs=vp8", videoBitsPerSecond: 12_000_000 });
    const data = new Promise<string>((resolve) => {
      recorder.ondataavailable = (event: any) => {
        const reader = new view.FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.readAsDataURL(event.data);
      };
    });
    recorder.start();
    // Noise, so that it needs more than one piece.
    for (let frame = 0; frame < 24; frame++) {
      const image = context.createImageData(640, 360);
      for (let index = 0; index < image.data.length; index++) image.data[index] = index % 4 === 3 ? 255 : Math.random() * 255;
      context.putImageData(image, 0, 0);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    recorder.stop();
    return data;
  });
  const video = Buffer.from(clip, "base64");
  expect(video.length).toBeGreaterThan(1024 * 1024);
  write(project, { "reports/clip.webm": video });

  await test.step("a video plays to its end and from another place", async () => {
    await path("reports/clip.webm").click();
    const player = pane.locator("video");
    await expect.poll(() => player.evaluate((element) => (element as any).readyState)).toBeGreaterThan(0);
    await page.mouse.move(2, 2);
    await shoot("video");
    await player.evaluate((element) => (element as any).play());
    await expect.poll(() => player.evaluate((element) => (element as any).ended), { timeout: 20_000 }).toBe(true);
    await player.evaluate((element) => { (element as any).currentTime = 0.5; });
    await expect.poll(() => player.evaluate((element) => (element as any).currentTime)).toBeCloseTo(0.5);
  });

  await test.step("a video of a runner that is away says why, and plays once it is back", async () => {
    await path("reports/").click();
    await expect(tree.getByRole("button", { name: "clip.webm" })).toBeVisible();
    runner.network.isDead = true;
    runner.network.cut();
    const cutting = setInterval(() => runner.network.cut(), 300);
    await tree.getByRole("button", { name: "clip.webm" }).click();
    await expect(problem).toContainText("The runner did not answer", { timeout: 30_000 });
    clearInterval(cutting);
    runner.network.isDead = false;
    runner.network.cut();
    await problem.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => pane.locator("video").evaluate((element) => (element as any).readyState)).toBeGreaterThan(0);
  });
  await opened.close();
});

test("large images of a runner open, and above the limit only once after a warning", async ({ lab }) => {
  test.setTimeout(180_000);
  const opened = await start(lab, "discussion", "![Phrase](test-reports/screenshots/phrase.webp)\n\nAll 42 tests pass.");
  await checkLargeImages(opened.octave, join(opened.project, "test-reports/screenshots/phrase.webp"), "runner", { changed: "This file changed while it was read.", missing: "Nothing was found at this path on the runner." });
  await opened.close();
});
