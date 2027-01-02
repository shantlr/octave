import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { FakeClaude } from "../packages/agent-acp/test/steering/fake-claude.ts";
import { fixtureIds } from "../packages/core/src/scenarios.ts";
import { runnerAgents, type Turn } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { withVps } from "./vps-fixture.ts";

// A discussion on a runner from its creation on: which runner it gets, a start whose answer is lost, its brief and mockups, decisions
// and a stop while the runner is away, and a subscription that ends.

const question = "Continue with the sample?";

async function play({ agent, text, say, sh }: Turn) {
  assert.ok(agent instanceof FakeClaude);
  if (text.endsWith("First")) {
    say("first ");
    await delay(1000);
    sh(`mkdir -p brief studio/sample/v1 && printf 'Recovered discussion' > brief/brief.md && printf '<html><body>Recovered</body></html>' > studio/sample/v1/index.html && printf '{"title":"Recovered screen"}' > studio/sample/v1/design.json`);
    say("reply");
  } else if (text.endsWith("Follow")) {
    say(sh("cat brief/brief.md").trim());
  } else if (text.includes("Decision-")) {
    assert.ok(!(await agent.callTool("octave", "coordinate_briefs", {})).includes('"isError":true'));
    say((await agent.callTool("octave", "request_decision", { question })).includes('"isError":true') ? "deny" : "allow");
  } else {
    while (!agent.interrupts.length) await delay(20);
  }
}

await withVps(async (fixture) => {
  const agents = await runnerAgents(fixture, { play });
  let launches = 0;
  const app = await octave(fixture, {
    ...agents,
    client(...options) {
      const client = agents.client(...options);
      const start = client.startRun.bind(client);
      client.startRun = async (request) => {
        const state = await start(request);
        if (++launches > 1) return state;
        app.disconnect();
        throw Error("Lost launch confirmation");
      };
      return client;
    },
  });
  const { view, lastRun } = app;
  const handle: ReturnType<typeof app.core>["handle"] = (command) => app.core().handle(command);
  const isAway = () => lastRun("talk").outage?.state === "lost";
  const answers = () => view().entries.filter((entry) => entry.role === "agent" && entry.discussionId === "talk").map((entry) => entry.text);
  const status = () => lastRun("talk").status;
  try {
    // The choice of a runner counts from the creation on.
    handle({ type: "runner.prefer", projectId: null, mode: "discussion", runner: app.runner });
    const create = { type: "discussion.create", projectId: fixtureIds.octave, discussionId: "talk", title: "Test" } as const;
    assert.equal(handle(create).status, "accepted");
    handle({ type: "runner.enable", id: app.runner, enabled: false });
    assert.equal(handle({ ...create, discussionId: "disabled" }).status, "rejected");
    assert.equal(handle({ ...create, discussionId: "override", runner: "local" }).status, "accepted");
    handle({ type: "runner.prefer", projectId: null, mode: "discussion", runner: "local" });
    const runnerOf = () => view().discussions.find(({ id }) => id === "talk")?.runnerId;
    assert.equal(runnerOf(), app.runner);

    app.submit("talk", "First");
    await app.until(isAway, "the lost start");
    app.reopen();
    await delay(1500);
    assert.equal(status(), "streaming");
    assert.equal(runnerOf(), app.runner);
    app.connect();
    await app.until(() => status() === "completed", "the first reply");
    assert.equal(lastRun("talk").outage, undefined);
    assert.equal(agents.agents.claudes.filter(({ received }) => received.length).length, 1);
    assert.equal(view().briefs["talk"]?.plan?.outcomes[0]?.document, "Recovered discussion");
    assert.ok(JSON.stringify(view().designs).includes("Recovered screen"));
    app.reopen();
    app.submit("talk", "Follow");
    await app.until(() => status() === "completed", "the second reply");
    assert.equal(answers().at(-1), "Recovered discussion");
    console.log("A start without an answer happened once, and brief and mockups arrived after a restart.");

    for (const decision of ["deny", "allow"] as const) {
      const runId = app.submit("talk", `Decision-${decision}`);
      await app.until(() => status() === "waiting", "the question");
      const requests = () => view().requests.filter((request) => request.runId === runId);
      assert.equal(requests()[0]?.detail, question);
      app.disconnect();
      await app.until(isAway, "the outage");
      app.reopen();
      assert.equal(status(), "waiting");
      assert.equal(handle({ type: "request.answer", runId, requestId: requests()[0]!.id, decision }).status, "accepted");
      app.reopen();
      app.connect();
      await app.until(() => status() === "completed", "the decision");
      assert.equal(requests().length, 1);
      assert.equal(answers().at(-1), decision);
    }
    console.log("Decisions while the runner is away survived two restarts.");

    app.submit("talk", "Cancel");
    await agents.agents.claude("Cancel");
    app.disconnect();
    await app.until(isAway, "the outage");
    assert.equal(handle({ type: "run.cancel", runId: lastRun("talk").id }).status, "accepted");
    await delay(100);
    assert.equal(status(), "stopping");
    app.reopen();
    app.connect();
    await app.until(() => status() === "cancelled", "the stop");
    console.log("A stop while the runner is away reached the agent.");

    agents.ssh("cat > ~/.local/bin/claude", `#!/bin/sh\necho '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":null}'\n`);
    const before = launches;
    app.submit("talk", "Blocked");
    await app.until(() => status() === "failed", "the refusal");
    assert.equal(lastRun("talk").failure, "billing-unclear");
    assert.equal(launches, before);
    console.log("Without a subscription, nothing was sent.");
  } finally {
    app.close();
    await agents.close();
  }
});
