import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import type { AgentCatalog } from "@octave/contracts";
import { Core } from "@octave/core";
import { fixtureIds, scenarios } from "@octave/core/scenarios";
import { AcpConnector } from "../packages/agent-acp/src/connector.ts";
import { readRecording } from "../packages/agent-acp/src/recording.ts";
import { replay } from "../packages/agent-acp/src/replay.ts";

/** What recorded runs cost Octave: storage, writes and repeated updates. It contacts no agent. */
const recordings = join(import.meta.dirname, "..", "packages", "agent-acp", "recordings");
const root = mkdtempSync(join(tmpdir(), "octave-measure-"));
const rounds = 50;

console.log(`Stored per run: average growth of the database over ${rounds} runs\n`);
console.log("| Recording | Updates from agent | From agent | Text | Messages to core | Repeated | Stored per run | Core and replay CPU |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
try {
  for (const file of readdirSync(recordings).filter((name) => !name.includes("options") && !name.includes("resume-2"))) {
    for (const repeatUpdates of file === "claude-code-read.jsonl" ? [false, true] : [false]) await measure(file.replace(".jsonl", ""), repeatUpdates);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function measure(name: string, repeatUpdates: boolean) {
  const recording = readRecording(readFileSync(join(recordings, `${name}.jsonl`), "utf8"));
  const { backendId, scenario: kind } = recording.manifest;
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const databasePath = join(root, `${name}-${repeatUpdates}.db`);
  let messages = 0;
  let duplicates = 0;
  const agent = new AcpConnector({ folder: join(root, "agents"), start: (_, cwd) => replay(recording, cwd, { pace: 0, acceptAnyChoice: true, repeatUpdates }), onStats: (_, stats) => (duplicates = stats.duplicates) });
  const [modelId, thinkingId] = backendId === "codex" ? ["gpt-6-luna", "low"] : ["haiku", null];
  const model = { id: modelId, name: modelId, thinkingLevels: thinkingId ? [{ id: thinkingId, name: thinkingId }] : [] };
  const catalog: AgentCatalog = { ...agent.catalog, backends: agent.catalog.backends.map((backend) => ({ ...backend, availability: { status: "available" }, models: [model] })) };
  agent.restoreCatalog(catalog);
  const open = () => Core.start({ databasePath, scenario, agent, record: (name, details) => {
    if (/^run\.(completed|cancelled|interrupted|failed)$/.test(name)) messages = details?.eventCount ?? 0;
  }, onEvent: () => {} });
  const seed = open();
  for (let round = 0; round < rounds; round += 1) seed.handle({ type: "discussion.create", discussionId: `d-${round}`, projectId: fixtureIds.octave });
  seed.close();
  const emptySize = size(databasePath);
  const core = open();
  const workspace = () => core.handle({ type: "workspace.get" });
  const cpu = process.cpuUsage();
  for (let round = 0; round < rounds; round += 1) {
    const discussionId = `d-${round}`;
    const result = core.handle({ type: "message.submit", discussionId, submissionId: `s-${round}`, text: "Hello", selection: { backendId, modelId, thinkingId } });
    if (result.status !== "accepted") throw new Error(result.reason);
    let isStopped = false;
    while (true) {
      await wait(5);
      const { runs, entries, requests } = workspace();
      const run = runs.find(({ id }) => id === result.runId)!;
      if (!["streaming", "waiting", "stopping"].includes(run.status)) {
        if (run.failure) throw new Error(`${name} ended with ${run.failure}`);
        break;
      }
      for (const request of requests.filter(({ status }) => status === "pending")) core.handle({ type: "request.answer", runId: run.id, requestId: request.id, decision: kind === "allow" ? "allow" : "deny" });
      if (kind === "cancel" && !isStopped && (entries.find(({ runId, role }) => runId === run.id && role === "agent")?.text.length ?? 0) > 200) {
        isStopped = true;
        core.handle({ type: "run.cancel", runId: run.id });
      }
    }
  }
  const { user, system } = process.cpuUsage(cpu);
  const text = workspace().entries.findLast(({ role }) => role === "agent")?.text ?? "";
  const received = recording.frames.filter(({ from }) => from === "agent");
  const bytes = received.reduce((sum, { message }) => sum + JSON.stringify(message).length, 0);
  core.close();
  // The database grows in pages of 4 KB, so one run alone says little.
  const stored = (size(databasePath) - emptySize) / rounds;
  console.log(`| ${name}${repeatUpdates ? ", every update twice" : ""} | ${received.length} | ${kilobytes(bytes)} | ${text.length} B | ${messages} | ${duplicates} | ${kilobytes(stored)} | ${((user + system) / 1000 / rounds).toFixed(1)} ms |`);
}

/** Counts the pages in use. The core keeps the database to itself, so it has to be closed. */
function size(path: string) {
  const database = new DatabaseSync(path, { readOnly: true });
  const bytes = Number(database.prepare("SELECT (page_count - freelist_count) * page_size AS bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size").get()!["bytes"]);
  database.close();
  return bytes;
}

function kilobytes(bytes: number) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}
