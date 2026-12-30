import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Core } from "../packages/core/src/core.ts";
import { ScriptedAgent } from "../packages/core/src/agent.ts";
import { sampleSelection } from "../packages/core/src/sample-catalog.ts";
import { scenarios, fixtureIds } from "../packages/core/src/scenarios.ts";
import type { CommandRunner, Status } from "../packages/core/src/runners/command.ts";
import type { DiscussionRunners } from "../packages/core/src/runners/discussions.ts";

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (check()) return;
    await delay(50);
  }
  assert.ok(check(), "Timed out waiting for " + check.toString());
}

export async function checkDiscussion(databasePath: string, host: CommandRunner, fixture?: {
  runners: DiscussionRunners;
  path: string;
  revoke(): Promise<void>;
}) {
  const discussionId = "test-remote";
  let machine = "";
  let online = true;
  let connected: boolean | undefined;
  let launched = 0;
  let prepared = 0;
  const agent = new ScriptedAgent({ script: scenarios.empty.script, usesTool: !!fixture });
  const scenario = { ...scenarios.empty, projects: scenarios["busy-workspace"].projects };
  const open = () => Core.start({
    databasePath, agent, scenario, record() {}, onEvent() {}, cancelTimeout: 10,
    ...(fixture && { projectsFolder: join(fixture.path, "discussion-projects") }),
    discussionRunners: {
      pin: () => fixture?.runners.pin?.([fixture.path]),
      resolve({ runner }) {
        assert.equal(runner, machine);
        if (!online) throw Error("Offline");
        return {
          status: host.status.bind(host), cancel: host.cancel.bind(host),
          ...(host.reply && { reply: host.reply.bind(host) }),
          ...(host.brainstorm && { brainstorm: host.brainstorm.bind(host) }),
          async startAgent(request) {
            assert.ok(fixture && host.startAgent);
            return confirm(await host.startAgent(request));
          },
          async start(request) {
            assert.ok(!fixture);
            return confirm(await host.start(request));
          },
        };
        function confirm(status: Status) {
          if (++launched === 1) {
            online = false;
            throw Error("Lost launch confirmation");
          }
          return status;
        }
      },
      async prepare(place, selection, prompt, source) {
        prepared++;
        if (fixture) {
          return fixture.runners.prepare(place, { ...selection, backendId: "codex" }, prompt, source);
        }
        if (prompt.endsWith("First")) return "printf first; sleep 1; printf ' reply'; echo saved > state";
        if (prompt.endsWith("Follow")) return "cat state";
        return "sleep 30";
      },
      contact(_id, value) { connected = value; },
      pollMs: 50,
    },
  });
  let core = open();
  const submit = (text: string) => {
    const result = core.handle({ type: "message.submit", submissionId: text, discussionId, text, selection: sampleSelection });
    assert.equal(result.status, "accepted");
    return result.runId;
  };
  const workspace = () => core.handle({ type: "workspace.get" });
  const state = (id: string) => workspace().runs.find(run => run.id === id)?.status;
  try {
    core.handle({ type: "runner.add", name: "Fixture", host: "fixture" });
    machine = workspace().runners![0]!.id;
    core.handle({ type: "runner.prefer", projectId: null, mode: "discussion", runner: machine });
    const create = { type: "discussion.create", projectId: fixtureIds.octave, discussionId, title: "Test" } as const;
    assert.equal(core.handle(create).status, "accepted");
    assert.equal(workspace().discussions.find(item => item.id === discussionId)?.runnerId, machine);
    core.handle({ type: "runner.enable", id: machine, enabled: false });
    assert.equal(core.handle({ ...create, discussionId: "disabled" }).status, "rejected");
    assert.equal(core.handle({ ...create, discussionId: "override", runner: "local" }).status, "accepted");
    core.handle({ type: "runner.prefer", projectId: null, mode: "discussion", runner: "local" });
    const first = submit("First");
    await until(() => connected === false);
    assert.equal(workspace().runs.find(run => run.id === first)?.outage?.state, "lost");
    core.close();
    await delay(1300);
    core = open();
    assert.equal(state(first), "streaming");
    assert.equal(workspace().discussions.find(item => item.id === discussionId)?.runnerId, machine);
    online = true;
    await until(() => state(first) === "completed");
    assert.equal(workspace().runs.find(run => run.id === first)?.outage, undefined);
    assert.equal(prepared, 1);
    if (fixture) {
      assert.equal(workspace().briefs[discussionId]?.goal, "Recovered discussion");
      assert.ok(JSON.stringify(workspace().designs).includes("Recovered screen"));
    }
    core.close();
    core = open();
    const follow = submit("Follow");
    await until(() => state(follow) === "completed");
    assert.deepEqual(workspace().entries.filter(entry => entry.role === "agent").map(entry => entry.text.trim()), ["first reply", "saved"]);
    if (fixture) {
      for (const decision of ["deny", "allow"] as const) {
        const runId = submit("Decision-" + decision);
        await until(() => {
          assert.notEqual(state(runId), "failed", "Decision fixture failed before asking: " +
            JSON.stringify(workspace().entries.filter(e => e.runId === runId && e.role === "agent").map(e => e.text)));
          return state(runId) === "waiting";
        });
        const pending = workspace().requests.find(r => r.runId === runId)!;
        assert.equal(pending.detail, "Continue with the sample?");
        online = false;
        await until(() => connected === false);
        if (decision === "deny") await delay(500);
        core.close();
        core = open();
        assert.equal(state(runId), "waiting");
        assert.equal(core.handle({ type: "request.answer", runId, requestId: pending.id, decision }).status, "accepted");
        core.close();
        core = open();
        online = true;
        await until(() => state(runId) === "completed");
        assert.equal(workspace().requests.filter(r => r.runId === runId).length, 1);
        assert.equal(workspace().entries.filter(entry => entry.role === "agent").at(-1)?.text, decision);
      }
      console.log("Agent tool calls and offline approval and denial survived two restarts.");
    }
    online = false;
    const runId = submit("Cancel");
    await until(() => connected === false);
    assert.equal(core.handle({ type: "run.cancel", runId }).status, "accepted");
    await delay(100);
    assert.equal(state(runId), "stopping");
    core.close();
    core = open();
    online = true;
    await until(() => state(runId) === "cancelled");
    if (fixture) {
      await fixture.revoke();
      const refused = submit("Blocked");
      await until(() => state(refused) === "failed");
      assert.equal(connected, true);
      assert.equal(workspace().runs.find(run => run.id === refused)?.failure, "billing-unclear");
    }
    assert.equal(launched, fixture ? 4 : 2);
    assert.equal(agent.stats.connections, 0);
  } finally {
    core.close();
  }
}
