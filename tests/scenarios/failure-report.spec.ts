import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { expect, test } from "../support/lab.ts";

test("a failure report names the right instance and has no text or paths", async ({ lab }, info) => {
  const [a, b] = await Promise.all([lab.open("a"), lab.open("b", { scenario: "interrupted-agent" })]);
  await b.message.fill("Secret draft");
  await b.deliver(6);
  await b.crash();

  const errors = [{ message: "Expected Secret draft", stack: `Error: Expected Secret draft\n    at ${info.file}:12:3` }];
  const file = lab.report({ title: info.title, file: info.file, testId: info.testId, errors }, { ...lab.run, reports: `${lab.root}/reports` });
  const text = readFileSync(file, "utf8");
  const report = JSON.parse(text);

  expect(report).toMatchObject({
    scenario: "failure-report",
    failedAt: ["tests/scenarios/failure-report.spec.ts:12"],
    reproduce: `pnpm test:e2e --scenario failure-report --grep "${info.title}"`,
    versions: { electron: a.electronVersion },
    instances: [
      { profileId: "a", launchId: a.launchId, running: true },
      { profileId: "b", launchId: b.launchId, running: false, scenario: "interrupted-agent" },
    ],
  });
  expect(report.instances[1].events).toContainEqual(expect.objectContaining({ name: "agent.permission", profileId: "b", sequence: 6 }));
  // The logs themselves are clean, before the report replaces any path.
  for (const octave of [a, b]) expect(JSON.stringify(octave.diagnostics())).not.toContain("/");
  for (const secret of ["Secret draft", "passenger", homedir(), lab.root]) expect(text).not.toContain(secret);
  await a.quit();
});
