import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SharedConnection } from "../packages/core/src/runners/connection.ts";
import { repositoryRoot } from "./launch.ts";
import { runnerAgents, systemFolder } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { slowNetwork } from "./slow-network.ts";
import { withVps } from "./vps-fixture.ts";

// What agents on a runner notice of the connection that everything shares. `measure-runner.ts` says how fast it is, and
// `runner-connection.test.ts` has the cases that need no agent. Without a name it runs every part, each in a container of its own.

type Setting = Awaited<ReturnType<typeof prepare>>;

async function prepare(fixture: Parameters<Parameters<typeof withVps>[0]>[0]) {
  const agents = await runnerAgents(fixture);
  const network = await slowNetwork(fixture);
  const app = await octave({ ...fixture, config: network.config }, agents);
  return {
    fixture, agents, network, app,
    async begins(discussionId: string) {
      app.discuss(discussionId);
      app.submit(discussionId, `Start ${discussionId}`);
      const agent = await agents.agents.claude(`Start ${discussionId}`);
      agent.takes(await agent.message(1));
      agent.init();
      agent.says("Working.");
      await app.until(() => app.transcript(discussionId).length === 2, "the first text");
      return agent;
    },
    /** What the agent said, one piece after the other. */
    said: (discussionId: string) => app.transcript(discussionId).filter((line) => line.startsWith("agent: ")).map((line) => line.slice("agent: ".length)),
  };
}

const parts: Record<string, (setting: Setting) => Promise<void>> = {
  async text({ network, app, begins, said }) {
    network.roundTrip = 100;
    const agent = await begins("talk");
    assert.equal(network.count, 1, "The start and the updates share one connection");
    const words = Array.from({ length: 1000 }, (_, index) => `${index},`);
    let since = performance.now();
    for (const word of words) agent.says(word);
    await app.until(() => said("talk").join("").endsWith("999,"), "a lot of text", 90);
    assert.equal(said("talk").join(""), `Working.${words.join("")}`);
    assert.equal(network.count, 1);
    console.log(`1000 pieces of text came whole and in order after ${Math.round(performance.now() - since)} ms, over the connection of the start.`);

    network.silence();
    since = performance.now();
    agent.says("Unheard.");
    await app.until(() => said("talk").join("").endsWith("Unheard."), "the text after the silence", 35);
    const seconds = (performance.now() - since) / 1000;
    assert.ok(seconds < 30, `${seconds} s`);
    assert.equal(said("talk").join(""), `Working.${words.join("")}Unheard.`, "Nothing twice and nothing missing");
    assert.equal(network.count, 2);
    console.log(`A dead connection was noticed and replaced after ${Math.round(seconds)} s. The agent worked on, and no text is missing or there twice.`);
  },

  /** The loops on the runner look by themselves as well, so here they would have to wait too long for that. */
  async watch({ fixture, agents }) {
    const source = readFileSync(join(repositoryRoot, "packages/agent-runner/src/journal-watch.ts"), "utf8");
    agents.ssh("mkdir -p watch && cat > watch/journal-watch.ts", source);
    agents.ssh("cat > watch/check.ts", `
      import { DatabaseSync } from "node:sqlite";
      import { spawn } from "node:child_process";
      import { JournalWatch } from "./journal-watch.ts";
      const open = () => { const db = new DatabaseSync("watch/run.db"); db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS output(at INTEGER)"); return db; };
      const db = open();
      if (process.argv[2]) {
        for (let index = 0; index < 30; index++) {
          await new Promise((resolve) => setTimeout(resolve, 50 + index));
          db.prepare("INSERT INTO output VALUES(?)").run(Date.now());
        }
        process.exit();
      }
      const watch = new JournalWatch("watch/run.db");
      const late = [];
      spawn(process.execPath, [import.meta.filename, "write"]);
      for (let seen = 0; seen < 30; ) {
        const rows = db.prepare("SELECT at FROM output WHERE rowid>?").all(seen);
        for (const { at } of rows) late.push(Date.now() - at);
        seen += rows.length;
        if (seen < 30) await watch.changed(20000);
      }
      console.log(JSON.stringify(late.sort((a, b) => a - b)));
      process.exit();`);
    const late = JSON.parse(agents.ssh(`${systemFolder}/node-${agents.runtime.manifest.node.version}/bin/node watch/check.ts 2>/dev/null`)) as number[];
    assert.equal(late.length, 30);
    // A disk that is slower than all looks after a change leaves one for the next change, or for the loop.
    assert.ok(late[25]! < 100, String(late));
    console.log(`Another process read a change after ${late[15]} ms, and after ${late.at(-1)} ms at the latest.`);
    assert.equal(fixture.admin("rm -r /home/runner/watch"), "");
  },

  /** More than the 10 sessions that a server allows on one connection. */
  async many({ fixture, agents, network, app, begins, said }) {
    const names = Array.from({ length: 12 }, (_, index) => `many-${index}`);
    const working: Awaited<ReturnType<typeof begins>>[] = [];
    // All of them go on together, but a busy Mac needs too long to start them at the same moment.
    for (let index = 0; index < names.length; index += 4) working.push(...await Promise.all(names.slice(index, index + 4).map(begins)));
    for (const agent of working) agent.says("At once.");
    await app.until(() => names.every((name) => said(name).join(" ") === "Working. At once."), "the text of each run");
    assert.equal(fixture.admin(`ls ${systemFolder}/agents | wc -l`).trim(), "12");
    console.log(`12 runs worked at the same time over ${network.open} connections.`);
    for (const agent of working) {
      agent.result(agent.received, 10);
      agent.idle();
    }
    await app.until(() => names.every((name) => app.lastRun(name).status === "completed"), "the end of each run");

    // Another copy of Octave is connected and does nothing.
    await once(await SharedConnection.to("fixture", fixture.config).start("true"), "close");
    const session = fixture.admin(`ls ${systemFolder} | grep '^session-' | head -1`).trim().slice("session-".length);
    const client = agents.client({ config: network.config });
    assert.equal(await client.discard(session, { kind: "brainstorm", expected: (await client.brainstorm(session)) || {} }), true);
    console.log("A connection without a command holds up no cleanup.");
  },

  async transfer({ network, app, begins, said }) {
    const agent = await begins("talk");
    network.roundTrip = 100;
    const { count } = network;
    let transfer: ChildProcess | undefined;
    const large = SharedConnection.to("fixture", app.config).start("cat >/dev/null", { isLarge: true }).then((child) => {
      transfer = child;
      child.stdin!.on("error", () => {}).end(Buffer.alloc(2_000_000_000));
      return once(child, "close");
    });
    const delays: number[] = [];
    for (let round = 0; round < 15; round++) {
      const since = performance.now();
      agent.says(`Beside ${round}.`);
      await app.until(() => said("talk").at(-1)!.endsWith(`Beside ${round}.`), "the text beside a transfer");
      delays.push(performance.now() - since);
    }
    assert.equal(transfer?.exitCode, null, "The transfer still went on");
    transfer!.kill();
    await large;
    assert.equal(network.count, count + 1);
    assert.equal(app.lastRun("talk").outage, undefined);
    console.log(`Beside a large transfer, new text took at most ${Math.round(Math.max(...delays))} ms.`);
  },
};

// Each part in a process of its own, because a played agent reaches the tools of its runner over a changed `fetch`.
const wanted = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(parts);
if (wanted.length === 1) await withVps(async (fixture) => {
  const setting = await prepare(fixture);
  try {
    await parts[wanted[0]!]!(setting);
  } finally {
    setting.app.close();
    setting.network.close();
    await setting.agents.close();
  }
});
else {
  const codes = await Promise.all(wanted.map(async (name) => (await once(spawn(process.execPath, [...process.execArgv, import.meta.filename, name], { stdio: "inherit" }), "close"))[0] as number));
  assert.ok(codes.every((code) => code === 0));
}
