import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Ledger, waits } from "../../../packages/agent-acp/src/ledger.ts";
import { describeSleep, notesVariable, playedVariable, sleepsSince, type Ask } from "../../../tools/test-sleep.ts";

const root = join(import.meta.dirname, "../../..");
const at = (time: string) => Date.parse(`2026-03-05T${time}+01:00`);
const kernel = (from: number, to: number) => ["sleep", "wake"].map((name, index) => `kern.${name}time: { sec = ${Math.floor([from, to][index]! / 1000)}, usec = 520995 } Thu Mar  5 14:56:48 2026\n`).join("");
const row = (time: string, kind: string, text: string) => `2026-03-05 ${time} +0100 ${kind.padEnd(20)}\t${text}          \n`;
/** Two sleeps with a short wake in the dark between them, among the other rows of a real log. */
const log = [
  row("12:00:00", "Sleep", "Entering Sleep state due to 'Clamshell Sleep':TCPKeepAlive=active Using AC (Charge:100%) 60 secs"),
  row("12:01:00", "Wake", "Wake from Deep Idle [CDNVA] : due to lid/User Using AC (Charge:100%)"),
  row("13:10:00", "Assertions", "PID 344(powerd) Summary PreventUserIdleSystemSleep \"Sleep\" 00:11:45"),
  row("13:12:00", "Sleep", "Entering Sleep state due to 'Clamshell Sleep':TCPKeepAlive=active Using Batt (Charge:95%) 3600 secs"),
  row("13:12:01", "Wake Requests", "[process=dasd request=SleepService deltaSecs=900]"),
  row("14:12:00", "DarkWake", "DarkWake from Deep Idle [CDNP] : due to rtc Using BATT (Charge:91%) 11 secs"),
  row("14:12:11", "Sleep", "Entering Sleep state due to 'Maintenance Sleep':TCPKeepAlive=active Using Batt (Charge:91%) 2580 secs"),
  row("14:55:11", "Wake", "Wake from Deep Idle [CDNVA] : due to lid/User Using AC (Charge:90%)"),
].join("");
const mac = (last: string, power: string | undefined = log): Ask => (program) => (program.endsWith("sysctl") ? last : power);
const slept = mac(kernel(at("14:12:12"), at("14:55:11")));
const times = (start: string, ask: Ask = slept, waits: [string, string][] = []) => sleepsSince(at(start), waits.map(([from, to]) => ({ from: at(from), to: at(to) })), ask).map(({ from, to }) => [from, to].map((time) => new Date(time).toISOString().slice(11, 19)));

test("a run knows each time that the Mac slept, and says when and for how long", () => {
  expect(times("13:00:00")).toEqual([["12:12:00", "13:12:00"], ["13:12:11", "13:55:11"]]);
  const notice = describeSleep(sleepsSince(at("13:00:00"), [], slept))!;
  expect(notice).toContain("2 times and for 1 h 43 min in total");
  expect(notice).toMatch(/from \d{4}-\d\d-\d\d \d\d:12:00 to (\d{4}-\d\d-\d\d )?\d\d:55:11/);
  for (const part of ["Failures don't count", "has to be repeated", "times are not valid"]) expect(notice).toContain(part);
  expect(describeSleep([{ from: 0, to: 97_000 }])).toContain(", for 1 min 37 s.");
  expect(describeSleep([])).toBeUndefined();
});

test("sleep before the run does not count, also when it began in the middle", () => {
  const asked: string[] = [];
  const ask: Ask = (program, args) => (asked.push(program), slept(program, args));
  expect(times("14:55:20", ask)).toEqual([]);
  // The log is large, so a run without sleep never reads it.
  expect(asked).toEqual(["/usr/sbin/sysctl"]);
  expect(times("14:12:05")).toEqual([["13:12:11", "13:55:11"]]);
});

test("sleep while a run waited for its turn does not count", () => {
  expect(times("13:00:00", slept, [["13:05:00", "14:12:03"]])).toEqual([["13:12:11", "13:55:11"]]);
  // The log can be a few seconds off, and the run goes on before macOS writes down the end.
  expect(times("13:00:00", slept, [["13:12:02", "14:55:09"]])).toEqual([]);
});

test("a gap in time is no sleep, however long", () => {
  // Load stops a program for minutes, and the last sleep is from the day before.
  expect(times("13:00:00", mac(kernel(at("12:00:01"), at("12:01:00"))))).toEqual([]);
  expect(times("13:00:00", mac(kernel(0, 0)))).toEqual([]);
});

test("the kernel fills in what the log does not have", () => {
  const last = kernel(at("14:12:12"), at("14:55:11"));
  const whole = [["13:12:12", "13:55:11"]];
  expect(times("13:00:00", (program) => (program.endsWith("sysctl") ? last : undefined))).toEqual(whole);
  expect(times("13:00:00", mac(last, "something else"))).toEqual(whole);
  // The end of the last sleep is not written yet.
  expect(times("14:12:05", mac(last, log.slice(0, log.lastIndexOf("2026-03-05"))))).toEqual([["13:12:11", "13:55:11"]]);
});

test("without an answer from the system, nothing is said", () => {
  expect(times("13:00:00", () => undefined)).toEqual([]);
  expect(times("13:00:00", () => "sysctl: unknown oid")).toEqual([]);
});

let folder: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-sleep-test-"));
  mkdirSync(join(folder, "macos"));
  // Every run below begins before that.
  const [from, to] = [Date.now() + 3_600_000, Date.now() + 5_400_000];
  writeFileSync(join(folder, "macos/sysctl"), `#!/bin/sh\ncat <<'END'\n${kernel(from, to)}END\n`, { mode: 0o755 });
  writeFileSync(join(folder, "macos/pmset"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // Without the file for notices, because the real run would repeat the played ones.
  env = { ...process.env, [playedVariable]: join(folder, "macos"), [notesVariable]: undefined };
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const run = (...args: string[]) => {
  const { status, stderr } = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { cwd: root, env, encoding: "utf8" });
  return { status, last: stderr.trim().split("\n").at(-1) };
};
const notice = expect.stringMatching(/^\[sleep\] The Mac slept during this run, .* for 30 min 0 s\./);

test.each([["passes", 0], ["fails", 1]])("a unit test run that %s keeps its result and ends with the notice", (_, code) => {
  writeFileSync(join(folder, "sample.test.js"), `test("sample", () => expect(${code}).toBe(0));`);
  writeFileSync(join(folder, "vitest.config.js"), `export default { test: { globals: true, globalSetup: [${JSON.stringify(join(root, "tools/unit-tests.ts"))}] } };`);
  expect(run("node_modules/vitest/vitest.mjs", "run", "sample.test.js", "--root", folder, "--config", join(folder, "vitest.config.js"))).toEqual({ status: code, last: notice });
});

test.each([["process.exitCode = 0", 0], ["process.exit(3)", 3], ["throw new Error('sample')", 1]])("a live test that ends with %s keeps its result and ends with the notice", (end, code) => {
  writeFileSync(join(folder, "live.ts"), `import ${JSON.stringify(join(root, "packages/agent-acp/live/sleep.ts"))};\n${end};`);
  expect(run(join(folder, "live.ts"))).toEqual({ status: code, last: notice });
});

test("only the wait before the first agent of a live test is left out", async () => {
  const ledger = new Ledger(join(folder, "ledger.db"));
  const before = Date.now();
  await ledger.reserve("codex", "sample", 10);
  const after = Date.now();
  await ledger.reserve("codex", "sample", 10);
  ledger.close();
  expect(waits).toHaveLength(1);
  expect(waits[0]!.from).toBeGreaterThanOrEqual(before);
  expect(waits[0]!.to).toBeLessThanOrEqual(after);
});

test("pnpm check repeats the notice at its end", () => {
  const { status, last } = run("tools/check.ts", "packages/agent-acp/test/installed.test.ts");
  expect(status).toBe(0);
  expect(last).toMatch(/^\[check\] test packages\/agent-acp\/test\/installed\.test\.ts: The Mac slept during this run/);
});

test("every live test looks for sleep", () => {
  const files = globSync("packages/agent-acp/live/**/*.ts", { cwd: root }).map((file) => ({ file, text: readFileSync(join(root, file), "utf8") })).filter(({ text }) => text.includes("sharedLedger"));
  expect(files.length).toBeGreaterThan(20);
  expect(files.filter(({ text }) => !/^import .*"\.{1,2}\/(agents|sleep)\.ts";$/m.test(text)).map(({ file }) => file)).toEqual([]);
});
