import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { withAttachments } from "@octave/contracts";
import { octave } from "./runner-octave.ts";
import { scriptedRunner, type Use } from "./scripted-model.ts";
import { withVps } from "./vps-fixture.ts";

// What the installed Claude Code may do in a remote Brainstorm session. Its permission rules are its own, so a simulated CLI
// cannot answer that. The CLI is real here, and a scripted model inside the container asks for the tools. No account, no tokens.
await withVps(async (fixture) => {
  const { admin } = fixture;
  const { runtime, client } = await scriptedRunner(fixture);
  const app = await octave(fixture, { runtime, client: (more) => client(more) });
  try {
    // The rules are patterns, and a folder can have such characters in its name.
    const chosen = await client().chooseStorage("~/disk [a] (b)*");
    assert.ok(chosen.status === "accepted");
    const root = chosen.storage.folder;
    app.core().saveRunnerStorage(app.runner, root);
    app.discuss("talk");
    const picture = app.file("screen 1.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const runs = () => app.view().runs.filter(({ discussionId }) => discussionId === "talk");

    async function turn(uses: Use[], correction?: string) {
      const count = runs().length;
      app.submit("talk", withAttachments(`PLAN:${JSON.stringify(uses)}`, count === 0 ? [picture] : []));
      if (correction !== undefined) {
        await app.until(() => admin("cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c 'mj[s] execute' || true") !== "0", "the agent", 120);
        await delay(3000);
        assert.ok(!app.steer("talk", correction).isQueued);
      }
      await app.until(() => app.lastRun("talk").status !== "streaming", "the reply", 180);
      assert.equal(app.lastRun("talk").status, "completed", JSON.stringify(app.lastRun("talk")));
      assert.equal(runs().length, count + 1);
      const reply = app.view().entries.filter((entry) => entry.runId === app.lastRun("talk").id && entry.role === "agent").map(({ text }) => text).join("").trim();
      const { told, corrected } = JSON.parse(reply) as { told: [boolean, string][]; corrected: boolean };
      return { corrected, results: told.map(([isError, text]) => ({ isError, text })) };
    }

    // The session has a folder as soon as something ran in it.
    await turn([]);
    const session = admin(`ls '${root}' | grep '^session-'`).trim().slice("session-".length);
    const checkout = `${root}/session-${session}`;
    const reads: Use[] = [
      ["Read", { file_path: `${checkout}/sample.txt` }],
      ["Grep", { pattern: "sample", path: checkout, output_mode: "content" }],
      ["Glob", { pattern: "*.txt", path: checkout }],
    ];
    const writes: Use[] = [
      ["Edit", { file_path: `${checkout}/sample.txt`, old_string: "sample", new_string: "changed" }],
      ["Write", { file_path: `${checkout}/new.txt`, content: "new" }],
      ["Write", { file_path: `../session-${session}/other.txt`, content: "new" }],
    ];
    const own: Use[] = [
      // The path is the one in the message, from the folder of the discussion.
      ["Read", { file_path: `.octave/attachments/${picture.id}/screen 1.png` }],
      ["Write", { file_path: `${root}/brainstorm-${session}/brief/brief.md`, content: "Goal" }],
      ["Write", { file_path: `${root}/brainstorm-${session}/studio/first/v1/index.html`, content: "<p>Sample</p>" }],
    ];
    for (const name of ["First message", "Follow-up"]) {
      const { results, corrected } = await turn([...reads, ...writes, ...own]);
      if (process.argv[2] === "--show") console.log(name, results);
      assert.equal(corrected, false);
      results.slice(0, 3).forEach(({ isError, text }, index) => {
        assert.ok(!isError, `${name}: ${reads[index]![0]} failed: ${text}`);
        assert.match(text, /sample/);
      });
      for (const { isError } of results.slice(3, 6)) assert.ok(isError, `${name}: the project can be changed`);
      assert.deepEqual(results[6], { isError: false, text: "image" });
      // Overwriting needs a read first, which is no matter of permission.
      if (name === "First message") for (const { isError, text } of results.slice(6)) assert.ok(!isError, text);
      assert.equal((await client({ storage: root }).review(session)).patch, "");
    }
    console.log("Claude Code reads and searches the project in both turns, cannot change it, opens an attached picture, and writes brief and studio.");

    const { corrected } = await turn([["Read", { file_path: `${checkout}/sample.txt`, wait: 12 }]], "Use tabs");
    assert.ok(corrected, "The model never got the correction");
    assert.deepEqual(app.transcript("talk").slice(-2).map((line) => line.slice(0, 14)), ["user: Use tabs", "agent: {\"told\""]);
    console.log("The real Claude Code took a correction into its running reply.");
  } finally {
    app.close();
  }
}, true);
