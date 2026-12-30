import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { LocalCommands, type CommandRunner } from "../packages/core/src/runners/command.ts";

export async function exercise(runner: CommandRunner) {
  const request = { id: "first", session: "demo", command: "printf hello; sleep 1; printf world" };
  await Promise.all([runner.start(request), runner.start(request)]);
  let output = "";
  let sequence = 0;
  for (let attempt = 0; attempt < 50; attempt++) {
    const status = await runner.status(request.id, sequence);
    assert.ok(status);
    for (const event of status.events) {
      assert.equal(event.sequence, ++sequence);
      output += event.text;
    }
    if (status.state === "completed") break;
    await delay(100);
  }
  assert.equal(output, "helloworld");
  assert.equal((await runner.start(request)).state, "completed");
  assert.deepEqual((await runner.status(request.id, sequence))?.events, []);
  assert.equal((await runner.cancel(request.id)).state, "completed");
  await runner.cancel("late");
  assert.equal((await runner.start({ ...request, id: "late" })).state, "cancelled");
  await runner.start({ ...request, id: "stop", command: "sleep 30" });
  await runner.cancel("stop");
  await delay(500);
  assert.equal((await runner.status("stop"))?.state, "cancelled");
}

await exercise(new LocalCommands(process.cwd()));
