import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { withAttachments } from "@octave/contracts";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { builtRuntime, workerSource } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { withVps } from "./vps-fixture.ts";

// What the installed Claude Code may do in a remote Brainstorm session. Its permission rules are its own, so a simulated CLI
// cannot answer that. The CLI is real here, and a scripted model inside the container asks for the tools. No account, no tokens.
const model = String.raw`
import json, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        messages = body.get("messages", [])
        parts = [part for message in messages if isinstance(message["content"], list) for part in message["content"]]
        texts = [message["content"] for message in messages if isinstance(message["content"], str)]
        texts += [part["text"] for part in parts if part["type"] == "text"]
        plans = [text for text in texts if "PLAN:" in text]
        block = {"type": "text", "text": "ok"}
        if body.get("tools") and plans:
            number = len(plans)
            plan = json.loads(plans[-1].split("PLAN:")[1].splitlines()[0])
            results = [part for part in parts if part["type"] == "tool_result" and part["tool_use_id"].startswith("toolu_%d_" % number)]
            if len(results) < len(plan):
                name, value = plan[len(results)]
                time.sleep(value.pop("wait", 0))
                block = {"type": "tool_use", "id": "toolu_%d_%d" % (number, len(results)), "name": name, "input": value}
            else:
                told = []
                for result in results:
                    content = result["content"]
                    if isinstance(content, list):
                        content = " ".join(part.get("text", part["type"]) for part in content)
                    told.append([bool(result.get("is_error")), content])
                block = {"type": "text", "text": json.dumps({"told": told, "corrected": "Use tabs" in json.dumps(messages)})}
        is_tool = block["type"] == "tool_use"
        usage = {"input_tokens": 1, "output_tokens": 1}
        start = dict(block, input={}) if is_tool else {"type": "text", "text": ""}
        delta = {"type": "input_json_delta", "partial_json": json.dumps(block["input"])} if is_tool else {"type": "text_delta", "text": block["text"]}
        events = [
            {"type": "message_start", "message": {"id": "msg", "type": "message", "role": "assistant", "model": body.get("model"), "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage}},
            {"type": "content_block_start", "index": 0, "content_block": start},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use" if is_tool else "end_turn", "stop_sequence": None}, "usage": usage},
            {"type": "message_stop"},
        ]
        self.send_response(200)
        if body.get("stream"):
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            for event in events:
                self.wfile.write(("event: %s\ndata: %s\n\n" % (event["type"], json.dumps(event))).encode())
        else:
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(dict(events[0]["message"], content=[block], stop_reason="end_turn")).encode())

ThreadingHTTPServer(("127.0.0.1", 8123), Model).serve_forever()
`;

type Use = [tool: string, input: Record<string, unknown>];

/** Takes a part of the real program out, and fails when it is not there any more. */
function without(text: string, part: string | RegExp, instead: string) {
  const changed = text.replace(part, instead);
  assert.notEqual(changed, text, `Nothing to replace: ${part}`);
  return changed;
}

await withVps(async (fixture) => {
  const { config, directory, admin } = fixture;
  // Only the account checks are left out, and Claude Code talks to the scripted model.
  const built = await builtRuntime(directory);
  const runner = without(without(built.files.runner, /const problem = status \? judge\(status\.value\) : "account-no-status";/, "const problem = null;"), /"ANTHROPIC_API_KEY",\s*"ANTHROPIC_AUTH_TOKEN",\s*"ANTHROPIC_BASE_URL",/, "");
  const runtime = { manifest: { ...built.manifest, runner: createHash("sha256").update(runner).digest("hex") }, files: { ...built.files, runner } };
  const source = without(without(workerSource, "os.umask(0o077)", 'os.umask(0o077)\nos.environ.update(ANTHROPIC_BASE_URL="http://127.0.0.1:8123", ANTHROPIC_API_KEY="sample", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")'),
    "def setup_agent(agent, install):", 'def setup_agent(agent, install):\n    return "verified"\n\n\ndef real_setup(agent, install):');
  const client = (more: SshOptions = {}) => new SshCommands("fixture", source, { config, runtime, ...more });
  execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-T", "fixture", "cat > model.py; nohup python3 model.py >/dev/null 2>&1 & sleep 1"], { input: model });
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
