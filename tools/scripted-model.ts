import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { builtRuntime, workerSource } from "./runner-agents.ts";
import type { Fixture } from "./vps-fixture.ts";

// A message with a line `PLAN:[["Bash", {"command": "ls"}]]` makes the model use these tools, one after the other. `wait` in an
// input are seconds before it does. Its reply says what it was told about each of them.
const model = String.raw`
import json, re, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

def plan_of(text):
    # Octave can repeat an earlier message around this one, also shortened.
    for piece in reversed(text.split("PLAN:")[1:]):
        try:
            return json.loads(piece.splitlines()[0])
        except ValueError:
            pass
    return []

class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        # Codex tries a WebSocket first.
        self.send_error(426)

    def codex(self, body):
        """The same for Codex, which has one tool for commands."""
        items = body.get("input", [])
        starts = [index for index, item in enumerate(items) if item.get("role") == "user" and "PLAN:" in json.dumps(item)]
        item = {"type": "message", "id": "msg", "role": "assistant", "content": [{"type": "output_text", "text": "ok"}]}
        if starts:
            text = next(part["text"] for part in items[starts[-1]]["content"] if "PLAN:" in part.get("text", ""))
            plan = plan_of(text)
            outputs = [item["output"] if isinstance(item["output"], str) else json.dumps(item["output"]) for item in items[starts[-1]:] if item.get("type") == "function_call_output"]
            # Codex answers before a long command has ended, and is asked again until it has.
            results, running = [], None
            for output in outputs:
                if running:
                    results[-1] += output
                else:
                    results.append(output)
                running = re.search(r"Process running with session ID (\d+)", output)
            call = {"type": "function_call", "id": "fc_%d_%d" % (len(starts), len(outputs)), "call_id": "call_%d_%d" % (len(starts), len(outputs))}
            if running:
                item = dict(call, name="write_stdin", arguments=json.dumps({"session_id": int(running[1]), "chars": "", "yield_time_ms": 30000}))
            elif len(results) < len(plan):
                # Everything that Codex knows about a command can be in there, such as a request to leave the sandbox.
                wanted = dict(plan[len(results)][1])
                wanted.pop("timeout", None)
                item = dict(call, name="exec_command", arguments=json.dumps({"cmd": wanted.pop("command"), **wanted}))
            else:
                item["content"][0]["text"] = json.dumps({"told": [[False, result] for result in results]})
        usage = {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2, "input_tokens_details": None, "output_tokens_details": None}
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for name, value in [("response.created", {"response": {"id": "r"}}), ("response.output_item.done", {"item": item}), ("response.completed", {"response": {"id": "r", "usage": usage}})]:
            self.wfile.write(("event: %s\ndata: %s\n\n" % (name, json.dumps(dict(value, type=name)))).encode())

    def do_POST(self):
        content = self.rfile.read(int(self.headers.get("content-length", 0)))
        if self.path.endswith("/responses"):
            return self.codex(json.loads(content))
        if not self.path.startswith("/v1/messages"):
            return self.send_error(404)
        body = json.loads(content)
        messages = body.get("messages", [])
        parts = [part for message in messages if isinstance(message["content"], list) for part in message["content"]]
        texts = [message["content"] for message in messages if isinstance(message["content"], str)]
        texts += [part["text"] for part in parts if part["type"] == "text"]
        plans = [text for text in texts if "PLAN:" in text]
        block = {"type": "text", "text": "ok"}
        if body.get("tools") and plans:
            number = len(plans)
            plan = plan_of(plans[-1])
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

/** A tool and its input. */
export type Use = [tool: string, input: Record<string, unknown>];

/** Takes a part of the real program out, and fails when it is not there any more. */
function without(text: string, part: string | RegExp, instead: string) {
  const changed = text.replace(part, instead);
  assert.notEqual(changed, text, `Nothing to replace: ${part}`);
  return changed;
}

/** An invented account for the real Codex, and the address of that model. */
const codexAccount = String.raw`
import base64, datetime, json, os, pathlib
folder = pathlib.Path.home() / ".codex"
folder.mkdir(exist_ok=True)
part = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
token = ".".join([part({"alg": "none"}), part({"email": "sample@example.invalid", "exp": 4102444800, "https://api.openai.com/auth": {"chatgpt_plan_type": "plus", "chatgpt_account_id": "sample"}}), "c2FtcGxl"])
(folder / "auth.json").write_text(json.dumps({"auth_mode": "chatgpt", "OPENAI_API_KEY": None, "tokens": {"id_token": token, "access_token": token, "refresh_token": "sample", "account_id": "sample"},
    "last_refresh": datetime.datetime.utcnow().isoformat() + "Z"}))
(folder / "config.toml").write_text('openai_base_url = "http://127.0.0.1:8123/v1"\nchatgpt_base_url = "http://127.0.0.1:8123/backend-api"\n[features]\nenable_request_compression = false\n')
`;

/** The real Claude Code and the real Codex on the runner of a check, above that model. Only the account checks are left out. No account, no tokens. */
export async function scriptedRunner({ config, directory }: Fixture) {
  const built = await builtRuntime(directory);
  const runner = without(without(built.files.runner, /const problem = status \? judge\(status\.value\) : "account-no-status";/, "const problem = null;"), /"ANTHROPIC_API_KEY",\s*"ANTHROPIC_AUTH_TOKEN",\s*"ANTHROPIC_BASE_URL",/, "");
  const runtime = { manifest: { ...built.manifest, runner: createHash("sha256").update(runner).digest("hex") }, files: { ...built.files, runner } };
  const source = without(without(workerSource, "os.umask(0o077)", 'os.umask(0o077)\nos.environ.update(ANTHROPIC_BASE_URL="http://127.0.0.1:8123", ANTHROPIC_API_KEY="sample", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")'),
    "def setup_agent(agent, install):", 'def setup_agent(agent, install):\n    return "verified"\n\n\ndef real_setup(agent, install):');
  const client = (more: SshOptions = {}) => new SshCommands("fixture", source, { config, runtime, ...more });
  execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-T", "fixture", "cat > model.py; nohup python3 model.py >/dev/null 2>&1 & sleep 1"], { input: model });
  execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-T", "fixture", "python3 -"], { input: codexAccount });
  return { runtime, client };
}
