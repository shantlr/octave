import type { FullConfig, Reporter, Suite } from "@playwright/test/reporter";
import { testRun } from "./test-run.ts";

export default class Timing implements Reporter {
  private suite?: Suite;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  onEnd() {
    const tests = this.suite?.allTests() ?? [];
    const attempts = tests.flatMap(test => test.results);
    const passed = tests.filter(test => test.results.at(-1)?.status === "passed" && test.expectedStatus === "passed").length;
    const retries = attempts.filter(result => result.retry > 0).length;
    const timeouts = attempts.filter(result => result.status === "timedOut").length;
    const longestWait = attempts.reduce((max, result) => Math.max(max,
      Number(result.annotations.find(item => item.type === "slot-wait-ms")?.description ?? 0)), 0);
    const elapsed = Math.max(1, Date.now() - testRun().startedAt);
    console.log(`[tests] e2e ${passed} passed in ${elapsed} ms including queue and build (${(passed * 60000 / elapsed).toFixed(1)}/min), ${timeouts} timeouts, ${retries} retries, longest slot wait ${longestWait} ms`);
  }
}
