import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { writeReport } from "../../../tests/support/report.ts";
import { repositoryRoot } from "../../../tools/launch.ts";

test("a report names no folder of the run, also not one beside its temporary folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-report-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const reports = join(root, "reports");
  const event = { at: "2027-01-01T00:00:00.000Z", name: "app.started", reason: `${root}/test-1/profiles/a and ${homedir()}/notes` };
  const file = writeReport(
    { id: "sample", startedAt: 0, workers: 1, root, build: "", electron: "", database: "", reports, headed: false },
    { title: "Sample", file: join(repositoryRoot, "tests/scenarios/smoke.spec.ts"), errors: [], testId: "sample-12345678" },
    "1",
    [{ profileId: "a", launchId: "l", scenario: "empty", isRunning: () => false, diagnostics: () => [event as never] }],
  );
  expect(JSON.parse(readFileSync(file, "utf8")).instances[0].events[0].reason).toBe("<temporary>/test-1/profiles/a and <home>/notes");
});
