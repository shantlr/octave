import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { expect, test, type Lab } from "../support/lab.ts";
import { expectGone, listeners, processTree, stillListening } from "../support/processes.ts";
import { readDiagnostics } from "../support/report.ts";
import { developmentProfileId, repositoryRoot } from "../../tools/launch.ts";

const sidebar = "apps/desktop/src/renderer/sidebar.tsx";
const core = "packages/core/src/ids.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// Reuse installed third-party packages. Keep each node_modules directory
// private (Vite writes caches there) and resolve workspace code locally.
function linkDependencies(folder: string, projects: string[]) {
  for (const project of projects) {
    const manifest = JSON.parse(readFileSync(join(folder, project, "package.json"), "utf8"));
    for (const [name, version] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const target = join(folder, project, "node_modules", name);
      const source = join(repositoryRoot, project, "node_modules", name);
      const path = String(version).startsWith("workspace:") ? join(folder, relative(repositoryRoot, realpathSync(source))) : source;
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(path, target, "junction");
    }
  }
}

/** Real worktrees of a disposable repository with the current source, including changes that are not committed. */
function createWorktrees(lab: Lab) {
  const repository = join(lab.root, "repository");
  const files = git(repositoryRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter((file) => file !== "" && existsSync(join(repositoryRoot, file)));
  for (const file of files) {
    mkdirSync(dirname(join(repository, file)), { recursive: true });
    // Node requires recursive mode for directory links. Keep relative targets inside the fixture.
    cpSync(join(repositoryRoot, file), join(repository, file), { recursive: true, verbatimSymlinks: true });
  }
  git(repository, "init", "--quiet");
  git(repository, "add", "--all");
  git(repository, "commit", "--quiet", "--message", "Source under test");

  const projects = files.filter((file) => /^(?:(?:apps|packages)\/[^/]+\/)?package[.]json$/.test(file)).map(dirname);
  return ["a", "b"].map((name) => {
    // Both folders have the same name, so only their paths can tell the profiles apart.
    const folder = join(lab.root, "worktrees", name, "octave");
    git(repository, "worktree", "add", "--quiet", "-b", `feature-${name}`, folder);
    linkDependencies(folder, projects);
    return folder;
  }) as [string, string];
}

function edit(folder: string, file: string, from: string, to: string) {
  const path = join(folder, file);
  const text = readFileSync(path, "utf8");
  if (!text.includes(from)) throw new Error(`${file} no longer contains the text this test changes`);
  writeFileSync(path, text.replace(from, to));
}

/** While other programs write many files, macOS can lose the news of a changed one. Then it is saved again, and the same code restarts nothing. */
async function expectNoticed(path: string, isDone: () => boolean | Promise<boolean>) {
  let saved = Date.now();
  await expect.poll(async () => {
    if (await isDone()) return true;
    if (Date.now() - saved > 5000) {
      writeFileSync(path, readFileSync(path));
      saved = Date.now();
    }
    return false;
  }, { intervals: [5], timeout: 60_000 }).toBe(true);
}

const build = (folder: string) => execFileSync(process.execPath, ["tools/build.ts"], { cwd: folder, stdio: "pipe" });
const buildOf = (folder: string) => join(folder, "apps/desktop/out/build");

test("rebuilding and restarting A leaves B and its draft alone", async ({ lab }) => {
  test.setTimeout(180_000);
  const [folderA, folderB] = createWorktrees(lab);
  const [idA, idB] = [developmentProfileId(folderA), developmentProfileId(folderB)];
  expect(idA).not.toBe(idB);
  expect(developmentProfileId(folderA)).toBe(idA);
  build(folderA);
  build(folderB);

  const a = await lab.open(idA, { build: buildOf(folderA) });
  const b = await lab.open(idB, { build: buildOf(folderB) });
  await b.message.fill("B is in the middle of this");
  await b.deliver();

  edit(folderA, sidebar, "New discussion</span>", "Changed in A</span>");
  build(folderA);
  await a.quit();
  const changed = await lab.open(idA, { build: buildOf(folderA) });
  await expect(changed.page.getByRole("button", { name: "Changed in A" })).toBeVisible();

  expect(b.isRunning()).toBe(true);
  await b.deliver();
  await expect(b.reply).toContainText("Existing fixtures have no type,");
  await expect(b.message).toHaveValue("B is in the middle of this");
  await expect(b.page.getByRole("button", { name: "Changed in A" })).toHaveCount(0);
  await Promise.all([changed.quit(), b.quit()]);
});

test("two development launchers reload only their own worktree", async ({ lab }) => {
  test.setTimeout(180_000);
  const profiles = join(lab.root, "development");
  const folders = createWorktrees(lab);
  const started: ChildProcess[] = [];
  const dev = (folder: string) => {
    const child = spawn(process.execPath, ["tools/dev.ts", "--hidden"], { cwd: folder, env: { ...process.env, OCTAVE_DEV_PROFILES: profiles }, stdio: ["ignore", "pipe", "pipe"] });
    started.push(child);
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const profileId = developmentProfileId(folder);
    const diagnostics = () => readDiagnostics(join(profiles, profileId, "logs"));
    lab.observed.push({ profileId, launchId: "development", scenario: "busy-workspace", isRunning: () => child.exitCode === null, diagnostics });
    const events = (name: string) => diagnostics().filter((event) => event.name === name).length;
    return { folder, child, events, output: () => output };
  };

  try {
    const [a, b] = [dev(folders[0]), dev(folders[1])];
    for (const instance of [a, b]) await expect.poll(() => instance.events("window.ready"), { message: instance.output(), timeout: 30_000 }).toBe(1);
    const address = (instance: typeof a) => instance.output().match(/http:\/\/127\.0\.0\.1:\d+\//)![0];
    expect(address(a)).not.toBe(address(b));
    const pids = [a, b].flatMap(({ child }) => processTree(child.pid!));
    const ports = listeners(pids);
    expect(ports.length).toBeGreaterThanOrEqual(2);

    // A third window with its own profile shows what hot reload does on A's server.
    const outDir = join(a.folder, "apps/desktop/out/dev");
    const viewer = await lab.open("viewer", { kind: "development", build: join(outDir, readdirSync(outDir)[0]!), rendererUrl: address(a) });
    await viewer.message.fill("Typed before the reload");
    edit(a.folder, sidebar, "New discussion</span>", "Changed in A</span>");
    await expectNoticed(join(a.folder, sidebar), () => viewer.page.getByRole("button", { name: "Changed in A" }).isVisible());
    await expect(viewer.message).toHaveValue("Typed before the reload");
    await viewer.quit();

    // The system can report a change that is none, or an older one late.
    writeFileSync(join(a.folder, core), readFileSync(join(a.folder, core), "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(a.events("app.started")).toBe(1);

    edit(a.folder, core, "`run-${", "`changed-run-${");
    await expectNoticed(join(a.folder, core), () => a.events("app.started") > 1);
    expect(a.events("app.started")).toBe(2);
    await expect.poll(() => a.events("window.ready"), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    expect(b.events("app.started")).toBe(1);
    expect(b.events("window.opened")).toBe(1);
    expect(b.child.exitCode).toBeNull();

    // A failed build must not restart the app.
    const source = readFileSync(join(a.folder, core), "utf8");
    const starts = a.events("app.started");
    writeFileSync(join(a.folder, core), "export const broken = (");
    await expectNoticed(join(a.folder, core), () => /error|unexpected/i.test(a.output()));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(a.events("app.started")).toBe(starts);

    const all = [...new Set([...pids, ...[a, b].flatMap(({ child }) => processTree(child.pid!))])];
    // A is asked to stop in the middle of a restart.
    const stops = a.events("app.stopping");
    writeFileSync(join(a.folder, core), source.replace("`changed-run-${", "`other-run-${"));
    await expectNoticed(join(a.folder, core), () => a.events("app.stopping") > stops);
    for (const { child } of [a, b]) child.kill("SIGINT");
    await expectGone(all);
    expect(await stillListening(ports)).toEqual([]);
    for (const folder of folders) expect(readdirSync(join(folder, "apps/desktop/out/dev"))).toEqual([]);
  } finally {
    for (const child of started) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      for (const pid of processTree(child.pid!)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  }
});
