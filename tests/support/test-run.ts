export interface TestRun {
  id: string;
  startedAt: number;
  workers: number;
  /** Disposable folder of this run. Everything a test writes is below it. */
  root: string;
  /** This run's own build of the app. */
  build: string;
  reports: string;
  headed: boolean;
}

export const testRunVariable = "OCTAVE_TEST_RUN";

export function testRun(): TestRun {
  const json = process.env[testRunVariable];
  if (!json) throw new Error("Start these tests with pnpm test:e2e. It gives each run its own folder and build.");
  return JSON.parse(json) as TestRun;
}
