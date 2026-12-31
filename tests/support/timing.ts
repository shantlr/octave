import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { FullConfig, Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";
import { repositoryRoot } from "../../tools/launch.ts";
import { testRun } from "./test-run.ts";

/** A full run has hundreds of tests. The terminal then shows only the slowest, and the file has all. */
const shown = 20;

const slotWait = ({ annotations }: TestResult) => Number(annotations.find(({ type }) => type === "slot-wait-ms")?.description ?? 0);

/** One line for each attempt of a test, the slowest first. Playwright leaves out the wait for a slot, because that has its own timeout. */
export function testTimes(tests: Pick<TestCase, "titlePath" | "location" | "results">[], root: string) {
  return tests
    .flatMap((test) => test.results.filter(({ status }) => status !== "skipped").map((result) => ({ ms: result.duration, name: `${relative(root, test.location.file)}:${test.location.line} › ${test.titlePath().slice(3).join(" › ")}${result.status === "passed" ? "" : ` (${result.status})`}` })))
    .toSorted((a, b) => b.ms - a.ms)
    .map(({ ms, name }) => `${(ms / 1000).toFixed(1).padStart(6)} s  ${name}`);
}

export default class Timing implements Reporter {
  private suite?: Suite;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  onEnd() {
    const run = testRun();
    const tests = this.suite?.allTests() ?? [];
    const times = testTimes(tests, join(repositoryRoot, "tests/scenarios"));
    if (times.length > 0) {
      mkdirSync(run.reports, { recursive: true });
      const file = join(run.reports, "times.txt");
      writeFileSync(file, `${times.join("\n")}\n`);
      console.log(`[tests] Time of each test, the slowest first${times.length > shown ? `. These are ${shown} of ${times.length}` : ""}:\n${times.slice(0, shown).join("\n")}\n[tests] All of them are in ${relative(repositoryRoot, file)}`);
    }
    const attempts = tests.flatMap(test => test.results);
    const passed = tests.filter(test => test.results.at(-1)?.status === "passed" && test.expectedStatus === "passed").length;
    const retries = attempts.filter(result => result.retry > 0).length;
    const timeouts = attempts.filter(result => result.status === "timedOut").length;
    const longestWait = attempts.reduce((max, result) => Math.max(max, slotWait(result)), 0);
    const elapsed = Math.max(1, Date.now() - run.startedAt);
    console.log(`[tests] e2e ${passed} passed in ${elapsed} ms including queue and build (${(passed * 60000 / elapsed).toFixed(1)}/min), ${timeouts} timeouts, ${retries} retries, longest slot wait ${longestWait} ms`);
  }
}
