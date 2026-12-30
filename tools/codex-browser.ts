import assert from "node:assert/strict";
import { loginSession } from "./auth-ssh.ts";
import { once } from "node:events";
import { get } from "node:http";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// The login process owns its tunnel. Only the Codex browser callback needs forwarding.
export function browserLogin(config: string, interactive: boolean, signal: AbortSignal) {
  return loginSession(config, 'exec "$HOME/.local/bin/codex" login', interactive, signal, [
    "-oExitOnForwardFailure=yes",
    "-L", "127.0.0.1:1455:127.0.0.1:1455", "-L", "[::1]:1455:127.0.0.1:1455",
  ]);
}

// Use a fixed, invented callback. Only the simulated CLI serves this route.
export const simulatedLogin = `exec python3 - <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
class Callback(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/octave-rehearsal":
            self.send_error(404)
            return
        (Path.home() / "signed-in").touch()
        self.send_response(204)
        self.end_headers()

server = HTTPServer(("127.0.0.1", 1455), Callback)
server.timeout = 10
server.handle_request()
PY`;

function callback() {
  return new Promise<boolean>(resolve => {
    const request = get("http://127.0.0.1:1455/octave-rehearsal", { agent: false }, response => {
      response.resume();
      resolve(response.statusCode === 204);
    });
    request.setTimeout(500, () => request.destroy());
    request.once("error", () => resolve(false));
  });
}

async function reserve(host: string) {
  const server = createServer(socket => socket.destroy());
  server.listen(1455, host);
  await once(server, "listening");
  return server;
}

export async function rehearseBrowser(config: string, signal: AbortSignal) {
  // A partial bind must fail before the SSH server executes the login command.
  for (const host of ["127.0.0.1", "::1"]) {
    const occupied = await reserve(host);
    try {
      assert.equal(await browserLogin(config, false, signal), 255);
    } finally {
      occupied.close();
    }
  }
  const finished = new AbortController();
  const login = browserLogin(config, false, signal).finally(() => finished.abort());
  const [exit, received] = await Promise.all([login, (async () => {
    while (!finished.signal.aborted) {
      await delay(100);
      if (!finished.signal.aborted && await callback()) return true;
    }
    return false;
  })()]);
  assert.ok(received, "The SSH callback did not reach the simulated CLI");
  for (const host of ["127.0.0.1", "::1"]) (await reserve(host)).close();
  console.log("Occupied port, SSH callback and tunnel shutdown passed.");
  return exit;
}
