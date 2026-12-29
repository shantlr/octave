/** Drags each resize handle in a hidden Octave and says what the frames cost. See docs/resize-performance.md. */
import { fixtureIds } from "../packages/core/src/scenarios.ts";
import { openDiscussionReview } from "../tests/support/discussion-review.ts";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build as buildPage } from "vite";
import type { Page } from "@playwright/test";
import { desktopRoot, fail, newId, repositoryRoot } from "./launch.ts";
import { drag, installProbe, measureHandle, readRefresh } from "./resize/drag.ts";
import { acquireTestLock } from "./test-lock.ts";
import { createFixture, fixture } from "./resize/fixture.ts";
import { median } from "./resize/measurements.ts";
import { openOctave } from "./resize/octave.ts";

const { values } = parseArgs({
  options: { rounds: { type: "string", default: "5" }, against: { type: "string" }, css: { type: "string", multiple: true, default: [] }, slowdown: { type: "string", default: "1" }, only: { type: "string", multiple: true }, out: { type: "string" } },
});
const rounds = Number(values.rounds);
const slowdown = Number(values.slowdown);
if (!Number.isSafeInteger(rounds) || rounds < 1) fail("--rounds takes a whole number from 1.");
if (!(slowdown >= 1)) fail("--slowdown takes a number from 1.");

const settled = async (page: Page) => {
  // The policy of the page forbids Playwright to wait for a condition inside it.
  while (await page.evaluate("document.getAnimations().some(({ playState }) => playState === 'running')")) await page.waitForTimeout(50);
  await page.waitForTimeout(400);
};

/** In this order in one window. Each opens what it needs and leaves it open for the next. */
const cases = [
  { id: "sidebar", handle: "Resize sidebar", content: "long discussion", distance: 150, grows: "right", open: async () => {} },
  {
    id: "studio",
    handle: "Resize Design Studio",
    content: "Studio preview, long discussion",
    distance: 140,
    grows: "left",
    open: async (page: Page) => {
      await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
      await page.frameLocator('iframe[title^="Preview of"]').getByRole("heading", { name: "Card 1", exact: true }).waitFor();
    },
  },
  {
    id: "review",
    handle: "Resize review",
    content: "large diff, long discussion",
    distance: -300,
    grows: "left",
    open: async (page: Page) => {
      await openDiscussionReview(page, fixtureIds.checkout);
      await page.getByRole("navigation", { name: "Changed files" }).getByRole("button", { name: new RegExp(`^${fixture.largeFile}`) }).click();
      await page.locator(".code [data-row='50']").waitFor();
    },
  },
  { id: "files", handle: "Resize files", content: "large diff", distance: 150, grows: "right", open: async () => {} },
  {
    id: "projects",
    handle: "Project sidebar width",
    content: "New Discussion project list",
    distance: 100,
    grows: "right",
    open: async (page: Page) => {
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("dialog", { name: "New discussion" }).waitFor();
    },
  },
] as const;
const chosen = cases.filter(({ id }) => !values.only || values.only.includes(id));
if (chosen.length === 0) fail(`--only takes one of ${cases.map(({ id }) => id).join(", ")}.`);

type Case = (typeof cases)[number]["id"];
type Row = { build: string; round: number; load: number; case: Case } & Awaited<ReturnType<typeof measureHandle>>[number];

const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-resize-")));
const checkouts = [...(values.against ? [{ name: "before", path: resolve(values.against) }] : []), { name: values.against ? "after" : "now", path: repositoryRoot }];
const own = checkouts.map(({ name, path }) => ({ name, path, folder: join(desktopRoot, "out", "resize", newId()), css: "" }));
/** The same build with a rule on top, to see what a part of the page costs or what a rule would save. */
const builds = [...own, ...values.css.map((css) => ({ ...own.at(-1)!, name: css, css }))];
const rows: Row[] = [];
// Tests of another worktree would triple the time of a frame.
const free = await acquireTestLock("unit");
let machine: { refresh: number; display: string; electron: string } | undefined;

try {
  for (const { path, folder } of own) await buildReadable(path, folder);
  const profile = await createFixture(root, builds[0]!.folder);
  for (let round = 1; round <= rounds; round += 1) {
    // Turns around each time, so what else the computer does falls on both.
    for (const [index, { name, folder, css }] of round % 2 === 1 ? [...builds.entries()] : [...builds.entries()].toReversed()) {
      const copy = join(root, `${round}-${index}`, fixture.profileId);
      mkdirSync(join(copy, ".."));
      cpSync(profile, copy, { recursive: true });
      const octave = await openOctave(folder, copy, "long-history");
      try {
        const { app, page } = octave;
        page.setDefaultTimeout(10_000);
        await page.addInitScript(installProbe);
        await page.reload();
        await page.getByTestId("profile").waitFor();
        await openLongDiscussion(page);
        const input = await page.context().newCDPSession(page);
        const refresh = await readRefresh(page);
        machine ??= {
          refresh,
          ...(await app.evaluate(({ screen }) => {
            const { size, scaleFactor, displayFrequency } = screen.getPrimaryDisplay();
            return { display: `${size.width} × ${size.height} at ${scaleFactor}x, ${displayFrequency} Hz`, electron: process.versions["electron"]! };
          })),
        };
        if (slowdown > 1) await input.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
        for (const { id, handle, distance, grows, open } of cases) {
          await open(page);
          if (!chosen.some((other) => other.id === id)) continue;
          // Only now, because a hidden part cannot be opened.
          const rule = css ? await page.addStyleTag({ content: css }) : undefined;
          await settled(page);
          for (const result of await measureHandle(octave, refresh, { label: handle, distance, grows })) rows.push({ build: name, round, load: loadavg()[0]!, case: id, ...result });
          await rule?.evaluate((element) => (element as unknown as { remove(): void }).remove());
        }
      } finally {
        await octave.close();
      }
      console.error(`Round ${round} of ${rounds}, ${name}: done`);
    }
  }
  report();
} finally {
  free();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  for (const { folder } of own) rmSync(folder, { recursive: true, force: true });
}

/** The ordinary production build, except that components keep their names. */
async function buildReadable(checkout: string, folder: string) {
  const { buildDesktop, rendererConfig } = (await import(pathToFileURL(join(checkout, "tools/build.ts")).href)) as typeof import("./build.ts");
  await buildDesktop(folder);
  const config = rendererConfig();
  await buildPage({ ...config, build: { outDir: join(folder, "renderer"), emptyOutDir: true, minify: false, rolldownOptions: { input: join(config.root!, "index.html") } } });
}

async function openLongDiscussion(page: Page) {
  await page.getByRole("region", { name: "OES" }).getByRole("button", { name: "Passenger types" }).click();
  const thread = page.getByTestId("thread");
  // Older pages load near the top.
  while ((await page.getByRole("button", { name: "Show earlier messages" }).count()) > 0) {
    await thread.evaluate((element) => void ((element as unknown as { scrollTop: number }).scrollTop = 0));
    await page.waitForTimeout(50);
  }
  await thread.evaluate((element) => {
    const pane = element as unknown as { scrollTop: number; scrollHeight: number };
    pane.scrollTop = pane.scrollHeight;
  });
  await settled(page);
}

function report() {
  const revision = (path: string) => {
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      return git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain", "--", "apps", "packages") ? " with changes" : "");
    } catch {
      return "not a Git checkout";
    }
  };
  const about = {
    builds: Object.fromEntries(builds.map(({ name, path }) => [name, revision(path)])),
    machine: `${cpus()[0]?.model}, ${process.platform} ${release()}`,
    load: `${Math.min(...rows.map(({ load }) => load)).toFixed(0)} to ${Math.max(...rows.map(({ load }) => load)).toFixed(0)}`,
    ...machine!,
    slowdown,
    rounds,
    window: "1340 × 840, hidden, production build with component names",
    fixture,
    drag,
  };
  console.log(`${JSON.stringify(about, null, 2)}\n`);
  console.log("Median of the rounds, with the lowest and the highest. Times are milliseconds. Work is processor time per frame.\n");
  console.log("| Handle | Beside it | Direction | Build | Interval p50 | Interval p95 | Missed | Work | Style | Layout | Paint | Script | Renders per commit |");
  console.log("| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const { id, handle, content } of chosen) {
    for (const direction of ["right", "left"] as const) {
      for (const { name } of builds) {
        const own = rows.filter((row) => row.case === id && row.direction === direction && row.build === name);
        const cell = (read: (row: Row) => number, digits = 1) => {
          const all = own.map(read);
          const [low, middle, high] = [Math.min(...all), median(all), Math.max(...all)].map((value) => value.toFixed(digits));
          return low === high ? low : `${middle} (${low}–${high})`;
        };
        const time = (key: keyof Row["time"], digits = 1) => cell((row) => row.time[key], digits);
        console.log(`| ${handle} | ${content} | ${direction} | ${name} | ${time("median")} | ${time("p95")} | ${time("missed", 0)} | ${time("work", 2)} | ${time("style", 2)} | ${time("layout", 2)} | ${time("paint", 2)} | ${time("script", 2)} | ${cell(({ renders }) => renders.renders / renders.commits)} |`);
      }
    }
  }
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ about, rows }, null, 1)}\n`);
}
