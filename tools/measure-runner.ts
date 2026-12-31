import { setTimeout as delay } from "node:timers/promises";
import { runnerAgents } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { slowNetwork } from "./slow-network.ts";
import { withVps } from "./vps-fixture.ts";

// How long a person waits for a runner that is 100 ms away, and what an agent costs there while it says nothing. The agents play on
// this Mac, and reach the runner without the slow network.

const roundTrip = 100;
const rounds = 10;
const middle = (times: number[]) => Math.round(times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)]!);

await withVps(async (fixture) => {
  const agents = await runnerAgents(fixture);
  const network = await slowNetwork(fixture);
  network.roundTrip = roundTrip;
  const app = await octave({ ...fixture, config: network.config }, agents);
  const soon = async (check: () => boolean) => {
    for (const end = Date.now() + 60_000; !check(); await delay(1)) if (Date.now() > end) throw new Error("Timed out");
  };
  const measure = async (work: () => Promise<unknown>) => {
    const started = performance.now();
    await work();
    return performance.now() - started;
  };
  try {
    app.discuss("talk");
    const starts: number[] = [];
    const connections: number[] = [];
    let agent!: Awaited<ReturnType<typeof agents.agents.claude>>;
    for (let round = 0; round < 4; round++) {
      const before = network.count;
      starts.push(await measure(async () => {
        app.submit("talk", `Message ${round}`);
        agent = await agents.agents.claude(`Message ${round}`);
      }));
      connections.push(network.count - before);
      agent.takes(await agent.message(1));
      agent.init();
      if (round === 3) break;
      agent.result(agent.received, 10);
      agent.idle();
      await soon(() => app.lastRun("talk").status === "completed");
    }
    const texts: number[] = [];
    const calls: number[] = [];
    for (let round = 0; round < rounds; round++) {
      await delay(100 + round * 7);
      texts.push(await measure(async () => {
        agent.says(` Text ${round}.`);
        await soon(() => app.transcript("talk").at(-1)!.includes(`Text ${round}.`));
      }));
    }
    for (let round = 0; round < rounds; round++) {
      await delay(100 + round * 7);
      calls.push(await measure(() => agent.callTool("octave", "search_sessions", { query: "sample" })));
    }
    // In nanoseconds, over all threads.
    const used = () => Object.fromEntries(fixture.admin("for one in /proc/[0-9]*; do printf '%s ' $(cat $one/task/*/schedstat 2>/dev/null | awk '{ n += $1 } END { printf \"%.0f\", n }'); tr '\\0' ' ' < $one/cmdline 2>/dev/null; echo; done").split("\n").flatMap((line) => {
      const role = line.match(/^(\d+) .*\.mjs (serve|execute|supervise) /);
      return role ? [[role[2]!, Number(role[1])]] : [];
    }));
    // What the last call left to do does not count.
    await delay(3000);
    const before = used();
    const opened = network.count;
    const since = performance.now();
    await delay(6000);
    const after = used();
    const seconds = (performance.now() - since) / 1000;
    console.log(JSON.stringify({
      roundTrip,
      firstStart: Math.round(starts[0]!), laterStarts: middle(starts.slice(1)), connectionsPerStart: connections.join(" "),
      newOutput: middle(texts), toolCall: middle(calls),
      idleCpuPercent: Object.fromEntries(Object.entries(after).map(([role, time]) => [role, Math.round((time - before[role]!) / seconds / 1e5) / 100])),
      connectionsWhileSilent: network.count - opened,
    }, null, 2));
  } finally {
    app.close();
    network.close();
    await agents.close();
  }
});
