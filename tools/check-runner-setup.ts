import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { RunnerSetup } from "../packages/core/src/runners/setup.ts";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
const install = process.argv[2] === "--preflight";
await withVps(async ({ config }) => {
  const client = new SshCommands("fixture", source, { config });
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
PY`], { stdio: "ignore", timeout: 30000 });
    console.log("Both CLIs installed and detected without login.");
    return;
  }
  const command = `mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/claude" <<'CLI'
#!/bin/sh
if test "$*" = "auth login"; then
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
assert json.loads(input())["method"] == "initialize"
print(json.dumps({"id": 1, "result": {}}), flush=True)
assert json.loads(input())["method"] == "initialized"
assert json.loads(input())["method"] == "account/read"
print(json.dumps({"method": "event"}))
name = plan.read_text().strip()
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
  console.log("Subscription gates and private account data passed.");
}, install);
