import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { TestInfo } from "@playwright/test";
import type { DiagnosticEvent } from "@octave/core/diagnostics";
import playwrightPackage from "@playwright/test/package.json" with { type: "json" };
import { repositoryRoot } from "../../tools/launch.ts";
import type { TestRun } from "./test-run.ts";

const recentEvents = 40;

export interface ReportedInstance {
  profileId: string;
  launchId: string;
  scenario: string;
  isRunning(): boolean;
  diagnostics(): DiagnosticEvent[];
}

/** Leaves out the error text, which can quote message bodies. The terminal still shows it. */
export function writeReport(run: TestRun, info: Pick<TestInfo, "title" | "file" | "errors" | "testId">, electronVersion: string, instances: ReportedInstance[]) {
  const scenario = relative(join(repositoryRoot, "tests/scenarios"), info.file).replace(/\.spec\.ts$/, "");
  const report = {
    testRun: run.id,
    scenario,
    test: info.title,
    failedAt: info.errors.map(({ stack }) => failedLine(stack, info.file)),
    reproduce: `pnpm test:e2e --scenario ${scenario} --grep "${info.title}"`,
    versions: { node: process.versions.node, playwright: playwrightPackage.version, electron: electronVersion, platform: `${process.platform}-${process.arch}` },
    instances: instances.toSorted((a, b) => a.profileId.localeCompare(b.profileId)).map((instance) => ({
      profileId: instance.profileId,
      launchId: instance.launchId,
      scenario: instance.scenario,
      running: instance.isRunning(),
      events: instance.diagnostics().slice(-recentEvents),
    })),
  };
  const folder = join(run.reports, `${scenario}-${info.testId.slice(-8)}`);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "report.json");
  writeFileSync(file, sanitizePaths(JSON.stringify(report, null, 2), run.root));
  return file;
}

function failedLine(stack = "", file: string) {
  const line = stack.split(`${file}:`)[1]?.match(/^\d+/)?.[0];
  return `${relative(repositoryRoot, file)}:${line ?? "unknown"}`;
}

function sanitizePaths(text: string, root: string) {
  const known: [string, string][] = [
    [repositoryRoot, "<repository>"],
    // The profiles are beside the temporary folder of the run.
    [root, "<temporary>"],
    [realpathSync(tmpdir()), "<temporary>"],
    [tmpdir(), "<temporary>"],
    [homedir(), "<home>"],
  ];
  return known.reduce((result, [path, name]) => result.replaceAll(path, name), text);
}

export function readDiagnostics(logs: string): DiagnosticEvent[] {
  return ["main.jsonl.1", "main.jsonl", "core.jsonl.1", "core.jsonl"]
    .flatMap((name) => {
      try {
        return readFileSync(join(logs, name), "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    })
    .map((line) => JSON.parse(line) as DiagnosticEvent)
    .sort((a, b) => a.at.localeCompare(b.at));
}
