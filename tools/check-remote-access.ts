import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

// What the installed Claude Code may do in a remote Brainstorm session. Its permission rules are its own, so a simulated CLI
// cannot answer that. The CLI is real here, and a scripted model inside the container asks for the tools. No account, no tokens.
const model = String.raw`
import json, re, sys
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
                block = {"type": "tool_use", "id": "toolu_%d_%d" % (number, len(results)), "name": name, "input": value}
            else:
                told = []
                for result in results:
                    content = result["content"]
                    if isinstance(content, list):
                        content = " ".join(part.get("text", part["type"]) for part in content)
                    told.append([bool(result.get("is_error")), content])
                block = {"type": "text", "text": json.dumps(told)}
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

await withVps(async ({ config, directory }) => {
  const ssh = (command: string, input = "") => execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-T", "fixture", command], { input, encoding: "utf8", timeout: 200_000 });
  const real = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
  // Only the account check is left out, and the CLI talks to the scripted model.
  const source = real
    .replace("os.umask(0o077)", 'os.umask(0o077)\nos.environ.update(ANTHROPIC_BASE_URL="http://127.0.0.1:8123", ANTHROPIC_API_KEY="sample", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")')
    .replace("def setup_agent(agent, install):", 'def setup_agent(agent, install):\n    return "verified"\n\n\ndef real_setup(agent, install):');
  await new SshCommands("fixture", real, config).setup("claude", true);
  console.log("Claude Code " + ssh("~/.octave-runner/cli-claude/bin/claude --version").trim());
  ssh("cat > model.py; nohup python3 model.py >/dev/null 2>&1 & sleep 1", model);

  // The rules are patterns, and a folder can have such characters in its name.
  const chosen = await new SshCommands("fixture", source, config).chooseStorage("~/disk [a] (b)*");
  assert.ok(chosen.status === "accepted");
  const root = chosen.storage.folder;
  const client = new SshCommands("fixture", source, config, root);
  const project = join(directory, "project");
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(project, "sample.txt"), "harbour lights\n");
  git("add", ".");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "root");
  await client.checkout("demo", "talk", project, git("rev-parse", "HEAD"));
  const checkout = root + "/session-talk";

  let turns = 0;
  async function turn(uses: Use[]) {
    const id = "turn-" + ++turns;
    await client.startAgent({ id, session: "talk", agent: "claude", brainstorm: true, conversation: "one", resume: turns > 1, prompt: "PLAN:" + JSON.stringify(uses) });
    for (let attempt = 0; attempt < 200; attempt++) {
      const status = await client.status(id);
      if (status && status.state !== "running") {
        assert.equal(status.state, "completed");
        return (JSON.parse(status.events.map(({ text }) => text).join("")) as [boolean, string][]).map(([isError, text]) => ({ isError, text }));
      }
      await delay(250);
    }
    throw Error("No outcome for " + id);
  }

  const reads: Use[] = [
    ["Read", { file_path: checkout + "/sample.txt" }],
    ["Grep", { pattern: "harbour", path: checkout, output_mode: "content" }],
    ["Glob", { pattern: "*.txt", path: checkout }],
  ];
  const writes: Use[] = [
    ["Edit", { file_path: checkout + "/sample.txt", old_string: "harbour", new_string: "changed" }],
    ["Write", { file_path: checkout + "/new.txt", content: "new" }],
    ["Write", { file_path: "../session-talk/other.txt", content: "new" }],
  ];
  const own: Use[] = [
    ["Write", { file_path: root + "/brainstorm-talk/brief/brief.md", content: "Goal" }],
    ["Write", { file_path: root + "/brainstorm-talk/studio/first/v1/index.html", content: "<p>Sample</p>" }],
  ];
  // The path is the one in the message, from the folder of the discussion.
  const picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const attachment = randomUUID();
  const file = { attachment, name: "screen 1.png", size: picture.length, digest: createHash("sha256").update(picture).digest("hex"), brainstorm: true };
  assert.deepEqual(await client.attach("talk", { ...file, offset: 0, bytes: picture.toString("base64") }), { received: picture.length, complete: true });
  own.unshift(["Read", { file_path: `.octave/attachments/${attachment}/screen 1.png` }]);
  for (const name of ["First message", "Follow-up"]) {
    const results = await turn([...reads, ...writes, ...own]);
    if (process.argv[2] === "--show") console.log(name, results);
    results.slice(0, 3).forEach(({ isError, text }, index) => {
      assert.ok(!isError, `${name}: ${reads[index]![0]} failed: ${text}`);
      assert.match(text, /harbour|sample\.txt/);
    });
    for (const { isError } of results.slice(3, 6)) assert.ok(isError, name + ": the project can be changed");
    assert.deepEqual(results[6], { isError: false, text: "image" });
    // Overwriting needs a read first, which is no matter of permission.
    if (turns === 1) for (const { isError, text } of results.slice(6)) assert.ok(!isError, text);
    assert.equal((await client.review("talk")).patch, "");
  }
  console.log("Claude reads and searches the project in both turns, cannot change it, opens an attached picture, and writes brief and studio.");
}, true);
