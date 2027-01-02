import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { maxImageBytes, maxImageBytesOnce, maxOpenedImageBytes } from "@octave/contracts";
import { limitFor } from "../src/review/local-image.ts";
import { RunnerFiles } from "../src/review/runner-files.ts";
import { eventually } from "./completion/fixture.ts";
import { localRunner } from "./support/local-runner.ts";
import { createRepository, write } from "./support/repository.ts";
import { sshd } from "./support/ssh-server.ts";

const sample = { "a.ts": "committed\n", "src/total.ts": "one\ntwo\n", "src/deep/b.ts": "b\n", "studio/list.html": "project" };

describe.skipIf(!existsSync(sshd))("files of a session on its runner", () => {
  let mac: string;
  let runner: Awaited<ReturnType<typeof localRunner>>;
  let files: RunnerFiles;
  let talk: { project: string; workspace: string };
  let work: { project: string; workspace: string };

  beforeAll(async () => {
    mac = mkdtempSync(join(tmpdir(), "octave-runner-files-"));
    runner = await localRunner();
    const repository = createRepository(join(mac, "harbor"), sample);
    talk = await runner.session("talk", repository, { files: { "studio/list.html": "own", "brief/brief.md": "# Brief" } });
    work = await runner.session("work", repository, { isImplementation: true });
    files = new RunnerFiles({ placeOf: (id) => ({ runner: "fixture", session: id, storage: null }) }, { resolve: () => runner.host, prepare: async () => {} }, new AbortController().signal);
  });
  afterAll(() => {
    runner?.close();
    rmSync(mac, { recursive: true, force: true });
  });

  const target = (path: string) => ({ path, names: ["harbor"] });
  const locate = (id: string, path: string) => files.locate(id, target(path));
  const preview = (id: string, path: string) => files.preview(id, target(path));
  const problem = (reason: string) => ({ status: "runner-problem", problem: reason });
  const copy = () => join(mac, `copy-${Math.random()}`);

  test("a path means the files of its own session, with changes that are not committed", async () => {
    write(work.project, { "a.ts": "edited\n", "new.ts": "new\n" });
    expect(await preview("work", "a.ts")).toEqual({ type: "text", text: "edited\n" });
    expect(await preview("talk", "a.ts")).toEqual({ type: "text", text: "committed\n" });
    for (const path of ["new.ts", "./new.ts", "harbor/new.ts", join(work.project, "src/../new.ts"), "~/.octave-runner/session-work/new.ts"]) {
      expect(await locate("work", path)).toEqual({ status: "found", kind: "file", path: join(work.project, "new.ts"), shown: "~/.octave-runner/session-work/new.ts", isOutside: false });
    }
    // The agent of a discussion works in its own folder, beside the project.
    expect(await locate("talk", "../session-talk/a.ts")).toMatchObject({ path: join(talk.project, "a.ts") });
    expect(await locate("talk", "brief/brief.md")).toMatchObject({ path: join(talk.workspace, "brief/brief.md") });
    expect(await locate("talk", ".")).toMatchObject({ kind: "folder", path: talk.workspace });
    expect(await locate("work", ".")).toMatchObject({ kind: "folder", path: work.project });

    expect(await locate("talk", "studio/list.html")).toEqual(problem("ambiguous"));
    expect(await preview("talk", join(talk.project, "studio/list.html"))).toMatchObject({ text: "project" });
    expect(await preview("talk", join(talk.workspace, "studio/list.html"))).toMatchObject({ text: "own" });
  });

  test("nothing outside of the session is read, whatever leads there", async () => {
    writeFileSync(join(runner.home, "secret"), "secret");
    write(talk.project, { "other.txt": "of the other session" });
    symlinkSync(join(runner.home, "secret"), join(work.project, "out"));
    symlinkSync(talk.project, join(work.project, "elsewhere"));
    symlinkSync("src", join(work.project, "linked"));
    linkSync(join(runner.home, "secret"), join(talk.workspace, "second-name"));
    const outside = ["/etc/hosts", "~/secret", "../../secret", "../session-talk/a.ts", join(talk.project, "a.ts"), join(talk.workspace, "brief/brief.md"), "out", "elsewhere", "elsewhere/other.txt", ".git", "~/.octave-runner/worker.sqlite", `${work.project}-other/a.ts`];
    for (const path of outside) {
      expect([path, await locate("work", path)]).toEqual([path, problem("outside")]);
      expect(await preview("work", path)).toEqual({ type: "runner-problem", problem: "outside" });
      const to = copy();
      expect(await files.fetch("work", target(path), to)).toEqual({ problem: "outside" });
      expect(statSync(to).size).toBe(0);
    }
    expect(await locate("talk", "second-name")).toEqual(problem("outside"));
    // A link within the session is as good as what it leads to.
    expect(await preview("work", "linked/total.ts")).toEqual({ type: "text", text: "one\ntwo\n" });
  });

  test("each reason has its own answer", async () => {
    execFileSync("mkfifo", [join(work.project, "pipe")]);
    write(work.project, { "closed.txt": "closed", "closed/inside.txt": "closed" });
    chmodSync(join(work.project, "closed.txt"), 0);
    chmodSync(join(work.project, "closed"), 0);
    for (const [path, reason] of [["gone.ts", "missing"], ["a.ts/b", "missing"], [join(work.project, "gone/away.ts"), "missing"], ["pipe", "special-file"], ["src", "folder"], ["closed.txt", "no-permission"], ["closed/inside.txt", "no-permission"]] as const) {
      expect([path, await preview("work", path)]).toEqual([path, { type: "runner-problem", problem: reason }]);
    }
    expect(await files.folder("work", target("closed"))).toEqual(problem("no-permission"));
    chmodSync(join(work.project, "closed"), 0o700);
    expect(await locate("never-started", "a.ts")).toEqual(problem("no-checkout"));
  });

  test("the limits of a preview are those of this Mac", async () => {
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(2 * 1024 * 1024)]);
    write(work.project, { "large.txt": "x".repeat(1024 * 1024 + 1), "data.bin": Buffer.from([1, 0, 2]), "large.png": png, "huge.png": Buffer.concat([png, Buffer.alloc(9 * 1024 * 1024)]) });
    expect(await preview("work", "large.txt")).toEqual({ type: "large", bytes: 1024 * 1024 + 1 });
    expect(await preview("work", "data.bin")).toEqual({ type: "binary", bytes: 3 });
    expect(await preview("work", "large.png")).toEqual({ type: "image", mediaType: "image/png", bytes: png.length, data: png.toString("base64") });
    expect(await preview("work", "huge.png")).toMatchObject({ type: "large" });
  });

  test("an opened image can be larger, and above its limit only the version that the person was asked about", async () => {
    const path = join(work.project, "shot.gif");
    const resize = (bytes: number) => {
      writeFileSync(path, "GIF89a");
      truncateSync(path, bytes);
    };
    const open = (image: "seen" | "open" | "once", version?: string) => files.preview("work", target("shot.gif"), limitFor("shot.gif", image, version));
    resize(maxImageBytes + 1);
    expect(await open("seen")).toEqual({ type: "large", bytes: maxImageBytes + 1 });
    expect(await open("open")).toMatchObject({ type: "image", bytes: maxImageBytes + 1 });
    resize(maxOpenedImageBytes);
    expect(await open("open")).toMatchObject({ type: "image", bytes: maxOpenedImageBytes });
    resize(maxOpenedImageBytes + 1);
    const offer = await open("open");
    expect(offer).toEqual({ type: "oversized", bytes: maxOpenedImageBytes + 1, version: expect.stringMatching(/^[\d:]+$/) });
    const { version } = offer as { version: string };
    expect(await open("once", version)).toMatchObject({ type: "image", bytes: maxOpenedImageBytes + 1 });
    resize(maxOpenedImageBytes + 1);
    expect(await open("once", version)).toEqual({ type: "runner-problem", problem: "changing" });
    resize(100);
    expect(await open("once", version)).toEqual({ type: "runner-problem", problem: "changing" });
    resize(maxImageBytesOnce + 1);
    expect(await open("open")).toEqual({ type: "large", bytes: maxImageBytesOnce + 1 });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(2_000_000)}</svg>`;
    write(work.project, { "map.svg": svg, "notes.png": "a\n".repeat(1_000_000) });
    expect(await files.preview("work", target("map.svg"), limitFor("map.svg", "open"))).toMatchObject({ type: "image", mediaType: "image/svg+xml" });
    expect(await files.preview("work", target("notes.png"), limitFor("notes.png", "open"))).toEqual({ type: "binary", bytes: 2_000_000 });
  }, 60_000);

  test("a folder is listed one level at a time, and says what is left out", async () => {
    write(work.project, { "many/b.txt": "", "many/A.txt": "", "many/ä.txt": "", "many/inner/c.txt": "" });
    symlinkSync("../src", join(work.project, "many/linked"));
    symlinkSync(talk.project, join(work.project, "many/away"));
    expect(await files.folder("work", target("many"))).toEqual({ status: "loaded", files: ["A.txt", "ä.txt", "away", "b.txt"], folders: ["inner", "linked"], omitted: 0 });
    expect(await files.folder("work", target(join(work.project, "many/linked")))).toMatchObject({ files: ["total.ts"], folders: ["deep"] });
    expect(await files.folder("work", target(work.project))).not.toMatchObject({ files: expect.arrayContaining([".git"]) });
    expect(await runner.host.look("work", "folder", target("many"), { limit: 3 })).toMatchObject({ folders: ["inner", "linked"], files: ["A.txt"], omitted: 3 });
  });

  test("a copy has every byte of the original, also where a preview stops", async () => {
    for (const bytes of [randomBytes(24 * 1024 * 1024), Buffer.alloc(0), Buffer.from("line\n{\"digest\":\"\"}\n")]) {
      writeFileSync(join(work.project, "original.bin"), bytes);
      const to = copy();
      expect(await files.fetch("work", target("original.bin"), to)).toMatchObject({ path: to });
      expect(readFileSync(to).equals(bytes)).toBe(true);
    }
  });

  test("a player gets any piece of a file, and hears of a change", async () => {
    writeFileSync(join(work.project, "clip.webm"), "0123456789");
    const part = (path: string, offset: number, limit: number) => files.part("work", target(path), { offset, limit });
    const first = await part("clip.webm", 0, 4);
    expect(first).toMatchObject({ size: 10, bytes: Buffer.from("0123").toString("base64") });
    expect(await part("clip.webm", 8, 4)).toEqual({ ...first, bytes: Buffer.from("89").toString("base64") });
    expect(await part("clip.webm", 10, 4)).toEqual({ ...first, bytes: "" });
    appendFileSync(join(work.project, "clip.webm"), "x");
    expect(await part("clip.webm", 0, 4)).not.toMatchObject({ version: "version" in first && first.version });
    expect(await part("../session-talk/a.ts", 0, 4)).toEqual({ problem: "outside" });
    expect(await part("src", 0, 4)).toEqual({ problem: "folder" });
  });

  test("images that come into view wait for each other, and never hold up what a person opens", async () => {
    const answers: (() => void)[] = [];
    const host = { look: () => new Promise((resolve) => answers.push(() => resolve({ problem: "missing" }))) };
    const slow = new RunnerFiles({ placeOf: () => ({ runner: "fixture", session: "work", storage: null }) }, { resolve: () => host as never, prepare: async () => {} }, new AbortController().signal);
    const pictures = Array.from({ length: 5 }, () => slow.picture("work", target("a.png")));
    await eventually(() => answers.length === 3, "the first images");
    const opened = slow.preview("work", target("a.ts"));
    await eventually(() => answers.length === 4, "the file that was opened");
    answers.shift()!();
    await eventually(() => answers.length === 4, "the next image");
    while (answers.length) { answers.shift()!(); await new Promise((resolve) => setTimeout(resolve, 5)); }
    await Promise.all([opened, ...pictures]);
  });

  test("a transfer that is cut, cancelled or overtaken by a change never counts as complete", async () => {
    const original = join(work.project, "long.bin");
    const size = 256 * 1024 * 1024;
    const interrupted = async (meddle: (to: string) => void) => {
      writeFileSync(original, "");
      truncateSync(original, size);
      const to = copy();
      const fetched = files.fetch("work", target("long.bin"), to);
      await eventually(() => existsSync(to) && statSync(to).size > 0, "the first bytes");
      expect(statSync(to).size).toBeLessThan(size);
      meddle(to);
      return fetched.finally(() => rmSync(to));
    };
    expect(await interrupted(() => runner.network.cut())).toEqual({ problem: "offline" });
    expect(await preview("work", "a.ts")).toMatchObject({ type: "text" });
    expect(await interrupted((to) => files.cancel(to))).toEqual({ isCancelled: true });
    expect(await interrupted(() => appendFileSync(original, "more"))).toEqual({ problem: "changing" });
    expect(await interrupted(() => truncateSync(original, 5))).toEqual({ problem: "changing" });
    expect(await files.fetch("work", target("long.bin"), join(mac, "no/such/folder"))).toEqual({ isUnwritable: true });
  });

  test("a runner that is away is no answer, and the same question works once it is back", async () => {
    runner.network.isDead = true;
    runner.network.cut();
    const asked = preview("work", "a.ts");
    await eventually(() => runner.network.open > 0, "the attempt");
    runner.network.cut();
    expect(await asked).toEqual({ type: "runner-problem", problem: "offline" });
    runner.network.isDead = false;
    runner.network.cut();
    expect(await preview("work", "a.ts")).toMatchObject({ type: "text" });
    mkdirSync(join(runner.home, "nowhere"));
    const moved = new RunnerFiles({ placeOf: () => undefined }, undefined, new AbortController().signal);
    expect(await moved.locate("work", target("a.ts"))).toEqual(problem("offline"));
  });
});
