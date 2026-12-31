import { browserLogin, rehearseBrowser, simulatedLogin } from "./codex-browser.ts";
import { recordAuth } from "./record-auth.ts";

const real = {
  detect: 'test -x "$HOME/.local/bin/codex" || exit 1; "$HOME/.local/bin/codex" --version || exit 2',
  install: 'npm install --ignore-scripts --no-audit --no-fund --prefix "$HOME/.local" -g @openai/codex',
  status: 'timeout 20 "$HOME/.local/bin/codex" login status',
  recheck: 'timeout 20 "$HOME/.local/bin/codex" login status',
};

// The simulated CLI deliberately writes untrusted output to both streams.
const simulate = `mkdir -p "$HOME/.local/bin" && cat > "$HOME/.local/bin/codex" <<'CLI'
#!/bin/sh
if test "$*" = "app-server"; then
  test -f "$HOME/signed-in" || exit 1
  read -r init
  echo '{"id":1,"result":{}}'
  read -r initialized
  read -r request
  echo '{"id":2,"result":{"requiresOpenaiAuth":true,"account":{"type":"chatgpt","planType":"pro","email":"private-fixture"}}}'
  exit 0
fi
echo private-fixture-output
echo private-fixture-error >&2
case "$*" in
  --version) exit 0 ;;
  "login status") test -f "$HOME/signed-in" ;;
  "login")
    ${simulatedLogin}
    ;;
  *) exit 2 ;;
esac
CLI
chmod 700 "$HOME/.local/bin/codex"`;

await recordAuth({
  provider: "codex", real, simulate,
  instructions: "Open the Codex sign-in link below in your Mac browser. Keep this terminal open and the link private.",
  login: (config, interactive, signal) => interactive ? browserLogin(config, true, signal) : rehearseBrowser(config, signal),
});
