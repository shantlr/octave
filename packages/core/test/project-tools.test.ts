import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// What the worker makes of the answers of mise. `tools/check-runner-tools.ts` does the same with the real one, on Linux.
let folder: string;
let checkout: string;
let mise: string;

/** Says what the test put in `ls.json`, and installs a program that only knows its version. */
const played = `#!/bin/sh
echo "$PWD $*" >> "$OCTAVE_TEST/calls"
env > "$OCTAVE_TEST/env"
case "$1" in
  ls) cat "$OCTAVE_TEST/warnings" >&2 2>/dev/null; cat "$OCTAVE_TEST/ls.json"; exit "$(cat "$OCTAVE_TEST/code" 2>/dev/null || echo 0)" ;;
  install)
    if test -f "$OCTAVE_TEST/problem"; then cat "$OCTAVE_TEST/problem" >&2; exit 1; fi
    sleep 0.2
    name="\${3%@*}"; version="\${3#*@}"; bin="$MISE_DATA_DIR/$(echo "$name" | tr : -)/$version/bin"; says="echo $version"
    test "$name" != "$(cat "$OCTAVE_TEST/broken" 2>/dev/null)" || says="echo 'error while loading shared libraries: libatomic.so.1: missing' >&2; exit 127"
    mkdir -p "$bin" && printf '#!/bin/sh\\n%s\\n' "$says" > "$bin/\${name#npm:}" && chmod +x "$bin/\${name#npm:}" ;;
  bin-paths) echo "$MISE_DATA_DIR/$(echo "\${2%@*}" | tr : -)/\${2#*@}/bin" ;;
esac
`;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-tools-")));
  checkout = join(folder, "session-work");
  mise = join(folder, "mise");
  mkdirSync(checkout);
  mkdirSync(join(folder, "tools"));
  writeFileSync(mise, played);
  chmodSync(mise, 0o700);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const script = `import json, sys
source = open(sys.argv[1]).read()
__file__ = sys.argv[2] + "/worker.py"
exec(source[:source.index("\\narguments = ")])
open_storage(None)
with db:
    db.execute("INSERT OR IGNORE INTO implementations VALUES('work')")
machine = lambda: "x64"
ensure_mise = lambda wanted, arch: Path(sys.argv[2]) / "mise"
data = json.loads(sys.argv[3])
print(json.dumps([prepare_tools({"session": "work", "without": data["without"], "runtime": {"mise": {"version": "1.0"}}}), run_environment("work")["PATH"]]))`;
const args = (without: string[]) => ["-c", script, join(import.meta.dirname, "../src/runners/worker.py"), folder, JSON.stringify({ without })];
const env = () => ({ ...process.env, OCTAVE_TEST: folder, MISE_NODE_VERSION: "16", MISE_DATA_DIR: "/of/the/person" });
type Answer = { tools?: { name: string; version: string; source: string }[]; skipped?: object[]; failed?: { key: string; name: string; version: string; problem: string; detail: string }[] };
const prepare = (...without: string[]) => {
  const [answer, path] = JSON.parse(execFileSync("python3", args(without), { env: env(), encoding: "utf8" })) as [Answer, string];
  return { ...answer, path };
};
const names = (versions: Record<string, string>, file = ".node-version") => {
  writeFileSync(join(checkout, file), "");
  writeFileSync(join(folder, "ls.json"), JSON.stringify(Object.fromEntries(Object.entries(versions).map(([name, version]) => [name, [{ version, requested_version: version, source: { type: "file", path: join(checkout, file) } }]]))));
};
const calls = () => (existsSync(join(folder, "calls")) ? readFileSync(join(folder, "calls"), "utf8").trim().split("\n") : []);

test("the tools of the project come first, the package manager before the npm of Node, and are installed once", () => {
  names({ node: "22.1.0", pnpm: "11.2.0", python: "3.12.0" });
  const { tools, path } = prepare();
  expect(tools).toEqual([{ name: "node", version: "22.1.0", source: ".node-version" }, { name: "pnpm", version: "11.2.0", source: ".node-version" }]);
  expect(path.split(":").slice(0, 2)).toEqual([`${folder}/tools/data/pnpm/11.2.0/bin`, `${folder}/tools/data/node/22.1.0/bin`]);
  // An installation takes place outside the repository.
  expect(calls().filter((call) => call.includes(" install "))).toEqual(["node@22.1.0", "pnpm@11.2.0"].map((tool) => `${folder}/tools/empty install --force ${tool}`));
  prepare();
  expect(calls().filter((call) => call.includes(" install "))).toHaveLength(2);
});

test("a pnpm that does not run on this machine comes from npm, and another tool is named", () => {
  names({ node: "22.1.0", pnpm: "11.2.0" });
  writeFileSync(join(folder, "broken"), "pnpm");
  expect(prepare().path.split(":")[0]).toBe(`${folder}/tools/data/npm-pnpm/11.2.0/bin`);
  names({ node: "24.1.0" });
  writeFileSync(join(folder, "broken"), "node");
  expect(prepare().failed).toMatchObject([{ name: "node", problem: "failed", detail: "This machine has no libatomic.so.1" }]);
});

test("mise runs nothing of the repository, and knows nothing of the person's own", () => {
  names({ node: "22.1.0" });
  prepare();
  const given = readFileSync(join(folder, "env"), "utf8");
  for (const line of ["MISE_SAFE=1", `MISE_CEILING_PATHS=${folder}`, `MISE_DATA_DIR=${folder}/tools/data`]) expect(given).toContain(line);
  expect(given).not.toMatch(/MISE_NODE_VERSION|\/of\/the\/person/);
});

test("without a file that can name a version, mise is not even needed", () => {
  writeFileSync(join(checkout, "package.json"), '{"engines":{"node":"20"},"volta":{"node":"18.0.0"}}');
  const { tools, path } = prepare();
  expect([tools, calls()]).toEqual([[], []]);
  expect(path).toBe(process.env["PATH"]);
});

test("a range that could not be looked up is a problem, and not a repository without versions", () => {
  names({});
  writeFileSync(join(folder, "warnings"), `mise WARN  Failed to resolve tool version list for node: [${checkout}/.nvmrc] node@21: error sending request\n`);
  expect(prepare().failed).toEqual([{ key: "node@21", name: "node", version: "21", problem: "no-download", detail: "error sending request" }]);
});

test.each([
  ["mise ERROR Failed to install core:node@99.0.0: precompiled node archive not found and compilation is disabled\n", "unknown-version", "precompiled node archive not found and compilation is disabled"],
  ["mise ERROR Failed to install core:node@99.0.0: error sending request: Connection refused\nmise ERROR Version: 1\n", "no-download", "error sending request: Connection refused"],
  ["mise ERROR Failed to install core:node@99.0.0: write: No space left on device (os error 28)\n", "full", expect.stringMatching(/ MB free$/)],
])("%s", (said, problem, detail) => {
  names({ node: "99.0.0", yarn: "4.0.0", pnpm: "11.2.0" });
  writeFileSync(join(folder, "problem"), said);
  // Yarn could not run without Node, so it is not a problem of its own.
  const { failed, path } = prepare();
  expect(failed!.map(({ key }) => key)).toEqual(["node@99.0.0", "pnpm@11.2.0"]);
  expect(failed![0]).toMatchObject({ problem, detail });
  expect(path).toBe(process.env["PATH"]);
});

test("going on without a tool holds for this version only", () => {
  names({ node: "99.0.0", pnpm: "11.2.0" });
  expect(prepare("node@99.0.0")).toMatchObject({ tools: [{ name: "pnpm" }], skipped: [{ name: "node", version: "99.0.0" }] });
  names({ node: "22.1.0", pnpm: "11.2.0" });
  expect(prepare("node@99.0.0")).toMatchObject({ tools: [{ name: "node" }, { name: "pnpm" }], skipped: [] });
});

test("a file that cannot be read is named, and another content asks again", () => {
  names({}, "mise.toml");
  writeFileSync(join(folder, "code"), "1");
  writeFileSync(join(folder, "warnings"), `mise ERROR error parsing config file: ${checkout}/mise.toml\nmise ERROR exec() is disabled in safe mode\n`);
  const [first] = prepare().failed!;
  expect(first).toMatchObject({ problem: "unreadable", name: "", detail: "error parsing config file: mise.toml. exec() is disabled in safe mode" });
  expect(prepare(first!.key)).toMatchObject({ tools: [], skipped: [{ name: "" }] });
  writeFileSync(join(folder, "warnings"), "mise ERROR something else\n");
  expect(prepare(first!.key).failed).toHaveLength(1);
});

test("two sessions that need the same tool at once install it once, and one that was interrupted does not count", async () => {
  names({ node: "22.1.0" });
  // What an interruption leaves.
  mkdirSync(join(folder, "tools/data/node/22.1.0/bin"), { recursive: true });
  const both = [1, 2].map(() => new Promise<number | null>((resolve) => spawn("python3", args([]), { env: env(), stdio: "ignore" }).once("exit", resolve)));
  expect(await Promise.all(both)).toEqual([0, 0]);
  expect(calls().filter((call) => call.includes(" install "))).toHaveLength(1);
});
