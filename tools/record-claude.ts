import assert from "node:assert/strict";
import { loginSession } from "./auth-ssh.ts";
import { recordAuth } from "./record-auth.ts";
import { simulateTurn } from "./simulate-vps-turn.ts";

// Keep the CLI's JSON (which can include an email address) on the disposable
// host. A Claude.ai login alone does not establish a subscription entitlement.
const status = `timeout 20 python3 - <<'PY'
import json
from pathlib import Path
import subprocess
import sys

cli = Path.home() / ".local/bin/claude"
try:
    result = subprocess.run([cli, "auth", "status"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    account = json.loads(result.stdout)
except (OSError, ValueError):
    sys.exit(2)
if not isinstance(account, dict):
    sys.exit(2)
if result.returncode == 1 and account.get("loggedIn") is False:
    sys.exit(1)
if result.returncode != 0 or account.get("loggedIn") is not True:
    sys.exit(2)
sys.exit(0 if account.get("authMethod") == "claude.ai" else 3)
PY`;

const real = {
  detect: 'test -x "$HOME/.local/bin/claude" || exit 1; "$HOME/.local/bin/claude" --version && "$HOME/.local/bin/claude" auth login --help || exit 2',
  install: 'npm install --no-audit --no-fund --prefix "$HOME/.local" -g @anthropic-ai/claude-code@latest',
  status,
  recheck: status,
};

const simulate = `mkdir -p "$HOME/.local/bin" && cat > "$HOME/.local/bin/claude" <<'CLI'
#!/bin/sh
echo private-fixture-error >&2
case "$*" in
  -p*)
    ${simulateTurn}
    printf '{"session_id":"sample","subtype":"success","is_error":false,"result":"%s","usage":{"input_tokens":5,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":2}}\\n' "$reply" ;;
  --version|"auth login --help") exit 0 ;;
  "auth login") echo private-fixture-link; touch "$HOME/signed-in" ;;
  "auth status")
    if test -f "$HOME/malformed"; then
      echo private-fixture
    elif test -f "$HOME/api"; then
      echo '{"loggedIn":true,"authMethod":"api_key"}'
    elif test -f "$HOME/signed-in"; then
      echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"pro","email":"private-fixture"}'
    else
      echo '{"loggedIn":false,"authMethod":"none"}'
      exit 1
    fi ;;
  *) exit 2 ;;
esac
CLI
chmod 700 "$HOME/.local/bin/claude"`;

await recordAuth({
  provider: "claude", real, simulate,
  verifySimulation(run) {
    assert.equal(run('touch "$HOME/api" && ' + status), 3);
    assert.equal(run('touch "$HOME/malformed" && ' + status), 2);
    console.log("API-key and malformed status rejection passed.");
  },
  instructions: "Open Claude Code’s link in your Mac browser. Choose your Claude subscription. Enter a code only if Claude Code asks in this terminal. Keep links and codes private.",
  login: (config, interactive, signal) => loginSession(config, 'exec "$HOME/.local/bin/claude" auth login', interactive, signal),
});
