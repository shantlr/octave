export interface TestRun {
  id: string;
  startedAt: number;
  workers: number;
  /** Disposable folder of this run. Everything a test writes is below it. */
  root: string;
  /** The build of the current source. Later runs of this checkout use it again, so no test changes it. */
  build: string;
  /** Found once for the whole run. It asks another program for its version. */
  electron: string;
  /** An empty database after all migrations. Each new profile starts with a copy. */
  database: string;
  reports: string;
  headed: boolean;
}

export const testRunVariable = "OCTAVE_TEST_RUN";

export function testRun(): TestRun {
  const json = process.env[testRunVariable];
  if (!json) throw new Error("Start these tests with pnpm test:e2e. It gives each run its own folder and a current build.");
  return JSON.parse(json) as TestRun;
}
