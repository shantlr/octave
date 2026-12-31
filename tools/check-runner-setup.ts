import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkDiscussion } from "./check-discussion.ts";
import { checkRemoteImplementation } from "./check-remote-implementation.ts";
import { setTimeout as delay } from "node:timers/promises";
import { RunnerSetup } from "../packages/core/src/runners/setup.ts";
import { SshCommands, sshDiscussions } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
const install = process.argv[2] === "--preflight";
await withVps(async ({ config, directory, restart }) => {
  const client = new SshCommands("fixture", source, config);
  await client.probe();
  for (const agent of ["claude", "codex"] as const) {
    assert.equal(await client.setup(agent), "missing");
    assert.equal(await client.setup(agent, true), install ? "signed-out" : "needs-npm");
    if (install) assert.equal(await client.setup(agent, true), "signed-out");
  }
  if (install) {
    // Validate the real CLI schema in the disposable signed-out fixture. No account output leaves it.
    execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-oForwardAgent=no", "-oClearAllForwardings=yes",
      "fixture", `python3 - <<'PY'
import json, pathlib, subprocess
cli = pathlib.Path.home() / ".octave-runner/cli-claude/bin/claude"
result = subprocess.run([cli, "auth", "status"], capture_output=True, timeout=20)
status = json.loads(result.stdout)
assert status["loggedIn"] is False and status["apiProvider"] == "firstParty"
codex = pathlib.Path.home() / ".octave-runner/cli-codex/bin/codex"
for command in ([cli, "-p", "--tools", "Read,Glob,Grep", "--setting-sources", "user", "--output-format", "json",
                 "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--allowedTools", "mcp__octave",
                 "--resume", "00000000-0000-4000-8000-000000000001"],
                [codex, "exec", "--json", "--sandbox", "read-only", "-c", 'mcp_servers.octave.command="python3"',
                 "resume", "00000000-0000-4000-8000-000000000001"]):
    subprocess.run([*command, "--help"], check=True, capture_output=True, timeout=10)
PY`], { stdio: "ignore", timeout: 30000 });
    console.log("Both CLIs installed and detected without login.");
    return;
  }
  const command = `mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/claude" <<'CLI'
#!/bin/sh
if test "$1" = "-p"; then
  python3 -c 'import json, sys
prompt = sys.stdin.read()
if prompt == "again":
    assert sys.argv[sys.argv.index("--resume")+1] == "private-claude"
if prompt == "renew":
    assert "--resume" not in sys.argv
print(json.dumps(dict(subtype="success", is_error=False, result=prompt, session_id="private-claude")))' "$@"
elif test "$*" = "auth login"; then
  test -t 0 || exit 2
  echo "Browser approval pending"
  read -r answer
  test "$answer" = approve && touch "$HOME/approved"
elif test -f "$HOME/override"; then
  cat "$HOME/override"
elif test -f "$HOME/approved"; then
  echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"private-fixture","subscriptionType":"max"}'
else
  echo '{"loggedIn":false,"authMethod":"none"}'
  exit 1
fi
CLI
cat > "$HOME/.local/bin/codex" <<'CLI'
#!/bin/sh
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r account
echo '{"id":2,"result":{"requiresOpenaiAuth":true,"account":{"type":"apiKey"}}}'
CLI
chmod 700 "$HOME/.local/bin/"*`;
  await client.start({ id: "fake", session: "test", command });
  for (let i = 0; i < 30 && (await client.status("fake"))?.state === "running"; i++) await delay(50);
  assert.equal((await client.status("fake"))?.state, "completed");
  assert.equal(await client.setup("codex"), "other-account");
  const sessions = new RunnerSetup();
  const request = { id: "fixture", agent: "claude", session: "first" } as const;
  try {
    assert.equal((await sessions.handle({ ...request, action: "login" }, client)).state, "terminal");
    assert.equal((await sessions.handle({ ...request, session: "other", action: "read" }, client)).state, "closed");
    let output = "";
    for (let i = 0; i < 60 && !output.includes("pending"); i++) {
      output += (await sessions.handle({ ...request, action: "read" }, client)).output ?? "";
      await delay(50);
    }
    assert.match(output, /Browser approval pending/);
    await sessions.handle({ ...request, action: "input", input: "approve\r" }, client);
    for (let i = 0; i < 60 && (await sessions.handle({ ...request, action: "read" }, client)).state !== "closed"; i++) await delay(50);
    assert.deepEqual(await sessions.handle({ ...request, action: "login" }, client), { state: "verified" });
    assert.equal(await client.setup("codex"), "other-account");
    console.log("Private PTY, account recheck, independent providers and API rejection passed.");
  } finally {
    sessions.close();
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "--allow-empty", "-qm", "root");
  await client.checkout("demo", "work", directory, git("rev-parse", "HEAD"));
  const turn = { id: "agent", session: "work", agent: "codex", prompt: "literal $(exit 3)" } as const;
  await assert.rejects(client.startAgent(turn), /other-account/);
  assert.equal(await client.status(turn.id), null);
  async function finish(id: string) {
    for (let i = 0; i < 40; i++) {
      const state = await client.status(id);
      if (state && state.state !== "running") return state;
      await delay(50);
    }
    throw Error("Run did not finish");
  }
  async function run(id: string, command: string) {
    await client.start({ id, session: "test", command });
    assert.equal((await finish(id)).state, "completed");
  }
  const account = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "pro" };
  for (const [id, fields, expected] of [
    ["api", { authMethod: "api_key" }, "other-account"],
    ["third-party", { apiProvider: "bedrock", authProvider: "firstParty" }, "other-account"],
    ["key-source", { apiKeySource: "api-key" }, "other-account"],
    ["no-plan", { subscriptionType: null }, "signed-in"],
    ["valid", {}, "verified"],
  ] as const) {
    await run(id, `echo '${JSON.stringify({ ...account, ...fields })}' > "$HOME/override"`);
    assert.equal(await client.setup("claude"), expected, id);
  }
  await run("simulate", `cat > "$HOME/.local/bin/codex" <<'PY'
#!/usr/bin/python3
import sys, json, pathlib
plan = pathlib.Path.home() / "plan"
if sys.argv[1] == "exec":
    prompt = sys.stdin.read()
    thread = "private-" + pathlib.Path.cwd().name
    if "Follow" in prompt.splitlines() or prompt == "again":
        assert sys.argv[sys.argv.index("resume")+1] == thread
    if prompt == "renew":
        assert "resume" not in sys.argv
    print(json.dumps(dict(type="thread.started", thread_id=thread)), flush=True)
    print(json.dumps(dict(type="item.completed", item=dict(type="command_execution", text="private-fixture"))))
    def reply(text):
        print(json.dumps(dict(type="item.completed", item=dict(type="agent_message", text=text))), flush=True)
    state = pathlib.Path.home() / ("state-" + pathlib.Path.cwd().name)
    def wait_for_disconnect():
        import time
        for _ in range(600):
            if (pathlib.Path.home() / "disconnected").exists():
                return
            time.sleep(.1)
        raise AssertionError("Desktop did not disconnect")
    if "Resolve the conflicts preserving both changes" in prompt:
        import subprocess
        assert "workspace-write" in sys.argv
        assert sys.argv[sys.argv.index("resume")+1] == thread
        target = prompt.split("Merge commit ")[-1].split()[0]
        git = ["git", "-c", "user.name=Sample", "-c", "user.email=sample@example.invalid"]
        assert subprocess.run(git + ["merge", "--no-edit", target], capture_output=True).returncode == 1
        result = pathlib.Path("result.txt")
        assert "<<<<<<<" in result.read_text()
        result.write_text("ok and updated")
        subprocess.run(git + ["commit", "-am", "Resolved"], check=True, capture_output=True)
        reply("Resolved")
    elif "--skip-git-repo-check" in sys.argv:
        assert "workspace-write" in sys.argv and not pathlib.Path(".git").exists()
        brief = pathlib.Path("brief/brief.md")
        if prompt.startswith("Continue the same turn using these delayed Octave tool results."):
            assert sys.argv[sys.argv.index("resume")+1] == thread
            result, = json.loads(prompt.splitlines()[-1])
            assert result["tool"] == "request_decision" and result["result"]["isError"]
            reply("deny")
        elif "Decision-allow" in prompt or "Decision-deny" in prompt:
            import subprocess
            config = dict(arg.split("=", 1) for arg in sys.argv if arg.startswith("mcp_servers.octave."))
            proc = subprocess.Popen([json.loads(config["mcp_servers.octave.command"]),
                                     *json.loads(config["mcp_servers.octave.args"])],
                                    text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            def invoke(method, **params):
                print(json.dumps(dict(id=1, jsonrpc="2.0", method=method, params=params)), file=proc.stdin, flush=True)
                return json.loads(proc.stdout.readline())["result"]
            invoke("initialize", protocolVersion="2025-03-26")
            names = [entry["name"] for entry in invoke("tools/list")["tools"]]
            assert "coordinate_briefs" in names and "request_decision" in names
            context = invoke("tools/call", name="coordinate_briefs", arguments={})
            assert not context["isError"] and context["content"][0]["text"]
            question = {"question":"Continue with the sample?"}
            if "Decision-deny" in prompt:
                # The CLI finishes before the disconnected desktop can respond.
                import sqlite3, time
                print(json.dumps(dict(id=2, jsonrpc="2.0", method="tools/call",
                    params=dict(name="request_decision", arguments=question))), file=proc.stdin, flush=True)
                script, _, run = json.loads(config["mcp_servers.octave.args"])
                with sqlite3.connect(pathlib.Path(script).parent / "worker.sqlite") as db:
                    for _ in range(100):
                        if db.execute("SELECT 1 FROM tool_calls WHERE run=? AND sequence IS NOT NULL", (run,)).fetchone():
                            break
                        time.sleep(.01)
                proc.terminate()
                proc.wait()
            else:
                answer = invoke("tools/call", name="request_decision", arguments=question)
                proc.stdin.close()
                assert proc.wait() == 0
                reply("deny" if answer["isError"] else "allow")
        elif prompt.endswith("Concurrent"):
            reply("Drafting… ")
            wait_for_disconnect()
            brief.parent.mkdir(exist_ok=True)
            brief.write_text("Concurrent brief")
            reply("brief ready")
        elif "First" in prompt.splitlines():
            reply("first ")
            import time
            time.sleep(1)
            brief.parent.mkdir(exist_ok=True)
            brief.write_text("Recovered discussion")
            page = pathlib.Path("studio/sample/v1")
            page.mkdir(parents=True, exist_ok=True)
            (page / "index.html").write_text("<html><body>Recovered</body></html>")
            (page / "design.json").write_text(json.dumps(dict(title="Recovered screen")))
            reply("reply")
        else:
            assert brief.read_text().strip() == "Recovered discussion"
            reply("saved")
    elif "workspace-write" in sys.argv:
        import subprocess
        assert "Run the fixture tests" in prompt
        assert pathlib.Path("/.dockerenv").exists()
        assert not pathlib.Path("result.txt").exists()
        reply("Testing… ")
        if pathlib.Path("prepared").exists():
            assert ".octave/mockups/approved.html" in prompt
            assert pathlib.Path(".octave/mockups/approved.html").read_text() == "<main>Approved view</main>"
            wait_for_disconnect()
        import time
        time.sleep(2)
        pathlib.Path("result.txt").write_text("ok")
        subprocess.run(["python3", "-c", "assert open('result.txt').read() == 'ok'"], check=True)
        reply("tests passed")
    elif prompt.endswith("First"):
        reply("first ")
        import time
        time.sleep(1)
        state.write_text("saved")
        reply("reply")
    elif prompt.endswith("Follow"):
        reply(state.read_text())
    else:
        reply(prompt)
    print(json.dumps(dict(type="turn.completed")))
else:
    assert json.loads(input())["method"] == "initialize"
    print(json.dumps({"id": 1, "result": {}}), flush=True)
    assert json.loads(input())["method"] == "initialized"
    assert json.loads(input())["method"] == "account/read"
    print(json.dumps({"method": "event"}))
    name = plan.read_text().strip()
    if name == "expire":
        plan.write_text("free")
        name = "plus"
    print(json.dumps({"id": 2, "result": {"requiresOpenaiAuth": True, "account":
        {"type": "chatgpt", "planType": name, "email": "private-fixture"}}}), flush=True)
PY
echo unknown > "$HOME/plan"`);
  assert.equal(await client.setup("codex"), "signed-in");
  const subscriptions = ["go", "prolite", "promax", "self_serve_business_prolite", "edu_plus", "edu_pro"];
  for (const plan of [...subscriptions, "free", "self_serve_business_usage_based", "enterprise_cbp_usage_based"]) {
    await run(plan, `echo ${plan} > "$HOME/plan"`);
    assert.equal(await client.setup("codex"), subscriptions.includes(plan) ? "verified" : "signed-in", plan);
  }
  await run("change", 'echo expire > "$HOME/plan"');
  await client.startAgent({ ...turn, id: "expired" });
  const blocked = await finish("expired");
  assert.equal(blocked.state, "failed");
  assert.match(blocked.events[0]!.text, /Nothing was sent/);
  await run("restore", 'echo plus > "$HOME/plan"');
  for (const agent of ["codex", "claude"] as const) {
    const request = { ...turn, agent, id: "turn-" + agent };
    await client.startAgent(request);
    const result = await finish(request.id);
    assert.equal(result.state, "completed");
    assert.equal(result.events.map(event => event.text).join(""), turn.prompt);
    assert.deepEqual(await client.startAgent({ ...request, prompt: "duplicate" }), result);
  }
  restart();
  for (const agent of ["codex", "claude"] as const) {
    const request = { ...turn, agent, id: "resume-" + agent, prompt: "again" };
    await client.startAgent(request);
    const result = await finish(request.id);
    assert.equal(result.state, "completed");
    assert.deepEqual(result.events, [{ sequence: 1, text: "again" }]);
    const renewed = { ...request, id: "fresh-" + agent, conversation: "fresh", prompt: "renew" };
    await client.startAgent(renewed);
    assert.equal((await finish(renewed.id)).state, "completed");
    const missing = { ...request, id: "lost-" + agent, conversation: "missing", resume: true };
    await client.startAgent(missing);
    const refused = await finish(missing.id);
    assert.equal(refused.state, "failed");
    assert.deepEqual(refused.events, []);
  }
  console.log("Subscription gates, changed plan, private account data and provider session recovery passed.");
  const desktopConfig = join(directory, "desktop-ssh");
  writeFileSync(desktopConfig, readFileSync(config));
  await checkDiscussion(join(directory, "discussion.sqlite"), client, {
    path: directory, runners: sshDiscussions(async () => client, async () => { throw new Error("No attachments here"); }),
    revoke: () => run("revoke", 'echo unknown > "$HOME/plan"'),
  });
  console.log("Verified agent discussion, lost launch reply, restart, follow-up and offline cancellation passed.");
  await run("restore-after-discussion", 'echo plus > "$HOME/plan"');
  await checkRemoteImplementation(directory, new SshCommands("fixture", source, desktopConfig), desktopConfig,
    () => run("release-agents", 'touch "$HOME/disconnected"'));
}, install);
