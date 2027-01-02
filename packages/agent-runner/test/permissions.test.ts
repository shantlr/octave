import { randomUUID } from "node:crypto";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import type { AgentRun } from "@octave/core";
import { expect, test, vi } from "vitest";
import { run as sampleRun } from "../../agent-acp/test/support.ts";
import { fileURLToPath } from "node:url";
import { aRunner, thisMac, type Followed, type RunnerPlace } from "./places.ts";

const inside = (kind: "implementation" | "brainstorm", work: (runner: RunnerPlace) => Promise<void>) => async () => {
  const runner = await aRunner({ kind });
  try {
    await work(runner);
  } finally {
    await runner.close();
  }
};
const soon = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });
const requestsIn = ({ said }: Followed) => said.flatMap((message) => (message.type === "permission" ? [message] : []));
const typesIn = ({ said }: Followed) => said.map(({ type }) => type);
const sequenceOf = ({ said }: Followed) => Math.max(0, ...said.map((message) => (typeof message.sequence === "number" ? message.sequence : 0)));
const leaves = "cp report.txt /srv/reports";

test.each(["local","runner"])("an Octie on %s survives detachment and asks again for another read", async kind => {
  const place = kind==="local" ? await thisMac() : await aRunner();
  try {
    place.agents.onAgent = agent => { if ("loadsTools" in agent) agent.loadsTools = true; };
    const check = vi.fn(()=>({text:"allow",isError:false}));
    const run = sampleRun({ octie: true,
      historyTools:[{name:"octie_allow_request",title:"Private",description:"",inputSchema:{type:"object"},onOffered(){},call:check}],
      connectionId: randomUUID(), selection: { backendId: "codex", modelId: null, thinkingId: null } });
    const first = place.start(run);
    const agent = await place.agents.codex("Hello");
    const start = await agent.started(1);
    agent.records(start);
    expect(check).toHaveBeenCalledOnce();
    const read = () => agent.callTool("octave", "read_octie_file", { path: fileURLToPath(import.meta.url), required: true });
    const result = read();
    await soon(() => expect(requestsIn(first)).toHaveLength(1));
    const request = requestsIn(first)[0]!;
    const next = place.restart(run, { sequence: sequenceOf(first), pending: [], restore: () => {} });
    next.connection.answer(request.requestId, "allow");
    expect(JSON.stringify(await result)).toContain("const leaves");
    const again = read();
    await soon(() => expect(requestsIn(next)).toHaveLength(1));
    expect(requestsIn(next)[0]!.requestId).not.toBe(request.requestId);
    next.connection.answer(requestsIn(next)[0]!.requestId, "deny");
    expect(JSON.stringify(await again)).toContain("File not read");
    agent.says(start.turnId, "Done.");
    agent.completes(start.turnId);
    await soon(() => expect(typesIn(next)).toContain("completed"));
  } finally {
    await place.close();
  }
});

/** Codex waits for the person, because its command has to leave the sandbox. */
async function codexAsks(runner: RunnerPlace) {
  const run: AgentRun = sampleRun({ connectionId: randomUUID(), selection: { backendId: "codex", modelId: null, thinkingId: null } });
  const followed = runner.start(run);
  const agent = await runner.agents.codex("Hello");
  const start = await agent.started(1);
  agent.records(start);
  agent.runsCommand(start.turnId, "c1", leaves);
  const answers: unknown[] = [];
  void agent.asks(start.turnId, "c1", leaves).then((answer) => answers.push(answer));
  await soon(() => expect(requestsIn(followed)).toHaveLength(1));
  expect(requestsIn(followed)[0]).toMatchObject({ title: leaves, outsideSandbox: true });
  return { run, followed, agent, start, answers, requestId: requestsIn(followed)[0]!.requestId };
}

test.concurrent("Codex on a runner waits while Octave is away, and an answer from then counts once, also after a restart", inside("implementation", async (runner) => {
  const { run, followed, agent, start, answers, requestId } = await codexAsks(runner);
  runner.disconnect();
  followed.connection.answer(requestId, "allow");
  // Longer than anything on This Mac waits for a core that is gone.
  await new Promise((resolve) => setTimeout(resolve, 3500));
  expect(answers).toEqual([]);
  // The core saved the answer, and gives it again for each request that it finds in the journal.
  let next: Followed | undefined;
  next = runner.restart(run, { sequence: sequenceOf(followed), pending: [], restore: (message) => void (message.type === "permission" && next!.connection.answer(message.requestId, "allow")) });
  runner.reconnect();
  await soon(() => expect(answers).toMatchObject([{ decision: "accept" }]));
  next.connection.answer(requestId, "deny");
  // The same command again is another question.
  const again = agent.asks(start.turnId, "c2", leaves);
  await soon(() => expect(requestsIn(next!)).toHaveLength(1));
  expect(requestsIn(next)[0]!.requestId).not.toBe(requestId);
  next.connection.answer(requestsIn(next)[0]!.requestId, "allow");
  expect(await again).toMatchObject({ decision: "accept" });
  expect(answers).toHaveLength(1);
  agent.says(start.turnId, "Copied.");
  agent.completes(start.turnId);
  await soon(() => expect(typesIn(next!)).toContain("completed"));
}));

test.concurrent("an open request appears once after a restart and can still be denied, and Codex goes on in the same run", inside("brainstorm", async (runner) => {
  const { run, agent, start, answers, requestId } = await codexAsks(runner);
  runner.disconnect();
  // The core was closed before it saved the request.
  const next = runner.restart(run, { sequence: 0, pending: [], restore: () => {} });
  runner.reconnect();
  await soon(() => expect(requestsIn(next)).toMatchObject([{ requestId }]));
  next.connection.answer(requestId, "deny");
  await soon(() => expect(answers).toMatchObject([{ decision: "cancel" }]));
  agent.completes(start.turnId, "interrupted");
  const second = await agent.started(2);
  expect(second.text).toContain(`The person denied: ["${leaves}"]`);
  agent.records(second);
  agent.says(second.turnId, "The report stays here.");
  agent.completes(second.turnId);
  await soon(() => expect(typesIn(next)).toContain("completed"));
  expect(requestsIn(next)).toHaveLength(1);
  expect(typesIn(next)).not.toContain("cancelled");
}));

test.concurrent("Stop ends an open request", inside("implementation", async (runner) => {
  const { followed, agent, start, answers, requestId } = await codexAsks(runner);
  followed.connection.cancel();
  await soon(() => expect(followed.said).toContainEqual(expect.objectContaining({ type: "request-expired", requestId })));
  followed.connection.answer(requestId, "allow");
  agent.completes(start.turnId, "interrupted");
  await soon(() => expect(typesIn(followed)).toContain("cancelled"));
  expect(answers).not.toContainEqual(expect.objectContaining({ decision: "accept" }));
}));

test.concurrent("a request of an agent that is gone expires, and a late answer never reaches the next agent", inside("implementation", async (runner) => {
  const { followed, agent, requestId } = await codexAsks(runner);
  agent.crash();
  await soon(() => expect(followed.said).toContainEqual(expect.objectContaining({ type: "request-expired", requestId })));
  followed.connection.answer(requestId, "allow");
  await soon(() => expect(runner.agents.codexes.filter(({ starts }) => starts.length > 0)).toHaveLength(2));
  const next = runner.agents.codexes.findLast(({ starts }) => starts.length > 0)!;
  const start = await next.started(1);
  next.records(start);
  const answer = next.asks(start.turnId, "c1", leaves);
  await soon(() => expect(requestsIn(followed)).toHaveLength(2));
  const second = requestsIn(followed)[1]!;
  expect(second.requestId).not.toBe(requestId);
  followed.connection.answer(second.requestId, "deny");
  expect(await answer).toMatchObject({ decision: "cancel" });
}));

test.concurrent("Claude Code on a runner asks about a command, an edit outside the checkout and a protected file, and Octave refuses only what is unclear", inside("implementation", async (runner) => {
  const run = sampleRun({ connectionId: randomUUID(), selection: { backendId: "claude-code", modelId: null, thinkingId: null } });
  const followed = runner.start(run);
  const agent = await runner.agents.claude("Hello");
  const first = await agent.message(1);
  agent.takes(first);
  agent.init();
  const command = `cat > "$TMPDIR/edit.py" <<'EOF'\nprint("sample")\nEOF`;
  const allowed = agent.asks("t1", { name: "Bash", input: { command } });
  await soon(() => expect(requestsIn(followed)).toMatchObject([{ title: command }]));
  expect(requestsIn(followed)[0]).not.toHaveProperty("outsideSandbox");
  followed.connection.answer(requestsIn(followed)[0]!.requestId, "allow");
  expect(JSON.stringify(await allowed)).toContain('"allow"');
  const edit = agent.asks("t2", { name: "Write", input: { file_path: "/srv/note.txt", content: "x" } });
  await soon(() => expect(requestsIn(followed)).toHaveLength(2));
  expect(requestsIn(followed)[1]).toMatchObject({ title: "Edit /srv/note.txt" });
  followed.connection.answer(requestsIn(followed)[1]!.requestId, "allow");
  expect(JSON.stringify(await edit)).toContain('"allow"');
  const guarded = agent.asks("t3", { name: "Write", input: { file_path: ".git/config", content: "x" } });
  await soon(() => expect(requestsIn(followed)).toHaveLength(3));
  expect(requestsIn(followed)[2]).toMatchObject({ title: expect.stringMatching(/^Edit .*\/\.git\/config$/), detail: expect.stringContaining("a protected file of the workspace") });
  followed.connection.answer(requestsIn(followed)[2]!.requestId, "deny");
  expect(JSON.stringify(await guarded)).toContain('"deny"');
  const outside = agent.asks("t4", { name: "Bash", input: { command: "ps -A -o pid", dangerouslyDisableSandbox: true } });
  await soon(() => expect(requestsIn(followed)).toHaveLength(4));
  expect(requestsIn(followed)[3]).toMatchObject({ title: "ps -A -o pid", outsideSandbox: true });
  followed.connection.answer(requestsIn(followed)[3]!.requestId, "allow");
  expect(JSON.stringify(await outside)).toContain('"allow"');
  // Nobody can tell what this would create.
  symlinkSync("/nowhere/sample", join(runner.project, "broken"));
  for (const id of ["t5", "t6"]) expect(JSON.stringify(await agent.asks(id, { name: "Write", input: { file_path: "broken", content: "x" } }))).toContain('"deny"');
  agent.says("Done.");
  agent.result([first], 100);
  agent.idle();
  await soon(() => expect(typesIn(followed)).toContain("completed"));
  expect(followed.said.filter(({ type }) => type === "blocked")).toMatchObject([{ title: "Write broken" }]);
  expect(requestsIn(followed)).toHaveLength(4);
}));
