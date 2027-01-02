import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// What the worker prepares for the sandbox of an agent. `tools/check-runner-builds.ts` uses it with the real agents, on Linux.
let folder: string;
beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-private-"))); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const source = join(import.meta.dirname, "../src/runners/worker.py");
const script = `import sys
source = open(sys.argv[1]).read()
__file__ = sys.argv[2] + "/worker.py"
exec(source[:source.index("\\narguments = ")])
open_storage(None)
real = shutil.which
shutil.which = lambda name, **more: (sys.argv[2] + "/bwrap" if sys.argv[3] == "yes" else None) if name == "bwrap" else real(name, **more)
for session in sys.argv[4:]:
    prepare_private(session)
    print(json.dumps({"place": str(private_place(session)), "isPrivate": is_private(session)}))`;
const removal = script.slice(0, script.indexOf("real = ")) + `with db:
    db.execute("INSERT INTO removals(session,kind,bare,state) VALUES('one','brainstorm',?,'removing')", (sys.argv[2] + "/bare",))
finish_removal("one")`;
const prepare = (hasSandbox: boolean, ...sessions: string[]) => execFileSync("python3", ["-c", script, source, folder, hasSandbox ? "yes" : "no", ...sessions], { encoding: "utf8" }).trim().split("\n").map((line) => JSON.parse(line) as { place: string; isPrivate: boolean });
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const bwrap = (place: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(join(place, "bin/bwrap"), args, { encoding: "utf8" });
  return { status, args: stdout.split("\n"), stderr };
};

test("each session gets the packages of the setup, and changes only its own", () => {
  const cache = join(folder, "cache");
  write(join(cache, "pnpm/v11/files/00/a"), "package");
  write(join(cache, "pnpm/v11/index/b.json"), "index");
  write(join(cache, "other/file"), "unknown");
  mkdirSync(join(folder, "session-one"));
  linkSync(join(cache, "pnpm/v11/files/00/a"), join(folder, "session-one/linked"));
  const [one, two] = prepare(true, "one", "two");
  expect(one!.place).not.toBe(two!.place);

  // The checkout had the same file as the cache.
  writeFileSync(join(folder, "session-one/linked"), "changed");
  expect(readFileSync(join(cache, "pnpm/v11/files/00/a"), "utf8")).toBe("package");
  // Shown read-only inside of the sandbox, and there only.
  expect(readlinkSync(join(one!.place, "cache/pnpm/v11/files/00/a"))).toBe(join(one!.place, "shared/pnpm/v11/files/00/a"));
  expect(lstatSync(join(one!.place, "cache/pnpm/v11/index/b.json")).isFile()).toBe(true);
  expect(existsSync(join(one!.place, "cache/other"))).toBe(false);

  write(join(one!.place, "cache/pnpm/mine"), "mine");
  write(join(one!.place, "tmp/left"), "left");
  prepare(true, "one", "two");
  expect([one, two].map((each) => existsSync(join(each!.place, "cache/pnpm/mine")))).toEqual([true, false]);
  expect(readFileSync(join(one!.place, "tmp/left"), "utf8")).toBe("left");
});

// The program reads the sockets of the machine where Linux has them.
test.runIf(process.platform === "linux")("a command gets its own places below what its sandbox mounts", () => {
  write(join(folder, "bwrap"), `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
  execFileSync("chmod", ["+x", join(folder, "bwrap")]);
  const { place } = prepare(true, "one")[0]!;
  const { args } = bwrap(place, "--unshare-net", "--ro-bind", "/", "/", "--bind", "/work", "/work", "--", "make");
  const at = (...wanted: string[]) => args.findIndex((_, index) => wanted.every((each, offset) => args[index + offset] === each));
  const order = [at("--ro-bind", "/", "/"), at("--tmpfs", "/run"), at("--bind", join(place, "tmp"), "/tmp"), at("--tmpfs", join(folder, "private")), at("--bind", join(place, "cache"), join(folder, "cache")), at("--bind", "/work", "/work"), at("--", "make")];
  expect(order.every((index) => index >= 0)).toBe(true);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
});

test("a sandbox that has the network of the machine, or that is unknown, starts nothing", () => {
  write(join(folder, "bwrap"), `#!/bin/sh\necho started\n`);
  execFileSync("chmod", ["+x", join(folder, "bwrap")]);
  const { place } = prepare(true, "one")[0]!;
  for (const args of [["--ro-bind", "/", "/", "--", "make"], ["--unshare-net", "--ro-bind", "/usr", "/usr", "--", "make"], ["--", "make", "--unshare-net", "--ro-bind", "/", "/"], []]) {
    expect(bwrap(place, ...args)).toMatchObject({ status: 1, args: [""], stderr: expect.stringContaining("does not know this sandbox") });
  }
  // The agents look first whether it works.
  expect(bwrap(place, "--version").args[0]).toBe("started");
});

test("without bwrap on the machine nothing takes its place, also not what was there before", () => {
  const [before] = prepare(true, "one");
  expect(before!.isPrivate).toBe(true);
  const [after] = prepare(false, "one");
  expect(after!.isPrivate).toBe(false);
  expect(existsSync(join(after!.place, "bin/bwrap"))).toBe(false);
});

test("what a session kept for itself goes with its checkout", () => {
  const [one, two] = prepare(true, "one", "two");
  execFileSync("python3", ["-c", removal, source, folder]);
  expect([one, two].map((each) => existsSync(each!.place))).toEqual([false, true]);
});
