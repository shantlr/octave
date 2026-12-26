import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runSetup } from "../src/implementations/setup.ts";

let folder: string;
beforeEach(() => {
  // The same everywhere. A person can have another shell, whose words differ.
  vi.stubEnv("SHELL", "/bin/sh");
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-setup-")));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test.each([["exit 0", 0], ["exit 7", 7], ["no-such-program-anywhere", 127]])("%s gives its own exit code", async (command, exitCode) => {
  const { exitCode: found, left } = await runSetup(command, folder, () => {}).ended;
  expect([found, left]).toEqual([exitCode, 0]);
});

test("it runs in the checkout, with quotes and output as in a terminal, and without a terminal to wait for", async () => {
  const { output } = await runSetup(`pwd; echo "a 'b' $((1 + 1))" >&2; cat; printf 'one\\rtwo\\n'`, folder, () => {}).ended;
  expect(output.split("\n").sort()).toEqual(["", folder, "a 'b' 2", "two"].sort());
});

test("when Octave is killed, the command ends as well", async () => {
  const module = join(import.meta.dirname, "../src/implementations/setup.ts");
  const script = `import { runSetup } from ${JSON.stringify(module)}; runSetup("echo $$ > pid; sleep 60", ${JSON.stringify(folder)}, () => {});`;
  const octave = spawn(process.execPath, ["--input-type=module", "--disable-warning=ExperimentalWarning", "--eval", script], { stdio: "ignore" });
  const file = join(folder, "pid");
  await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, "utf8")).toMatch(/^\d+\n/), 5000);
  const pid = Number(readFileSync(file, "utf8"));
  expect(isAlive(pid)).toBe(true);
  octave.kill("SIGKILL");
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);
});
