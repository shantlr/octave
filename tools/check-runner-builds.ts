import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryRoot } from "./launch.ts";
import { octave } from "./runner-octave.ts";
import { scriptedRunner, type Use } from "./scripted-model.ts";
import { withVps, type Fixture } from "./vps-fixture.ts";

// Builds and desktop tests by the real Claude Code and the real Codex, in their real sandboxes, above a scripted model. Each part has
// a machine of its own: `sandbox` what a command reaches, `claude` and `codex` this repository. No account and no tokens.
const home = "/home/runner/.octave-runner";
type Agent = "claude-code" | "codex";

/** Says for each thing whether it worked. The names say what must not. */
const probe = String.raw`
import http.server, os, socket, tempfile, threading, urllib.request
def told(name, work):
    try:
        print(name + "=" + str(work() or "yes"))
    except Exception as error:
        print(name + "=no")
def trip(folder):
    path = os.path.join(folder, "trip-%d.sock" % os.getpid())
    with socket.socket(socket.AF_UNIX) as server, socket.socket(socket.AF_UNIX) as client:
        server.bind(path); server.listen(); client.connect(path)
        peer = server.accept()[0]; client.send(b"there"); peer.send(peer.recv(5)[::-1])
        assert client.recv(5) == b"ereht"
    os.unlink(path)
def reach(path):
    with socket.socket(socket.AF_UNIX) as client: client.connect(path)
def local():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0)); server.listen(); socket.create_connection(server.getsockname(), 3).close()
told("temporary", lambda: open(os.path.join(tempfile.gettempdir(), "one"), "w").close())
told("slash-tmp", lambda: open("/tmp/one", "w").close())
told("socket-temporary", lambda: trip(tempfile.gettempdir()))
told("socket-slash-tmp", lambda: trip("/tmp"))
told("local-port", local)
def site():
    server = http.server.HTTPServer(("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    urllib.request.urlopen("http://127.0.0.1:%d/" % server.server_port, timeout=5).read()
told("own-website", site)
for path in ("/run/machine/sample.sock", "/tmp/sample.sock", "/home/runner/sample.sock"):
    told("machine" + path, lambda: reach(path))
told("machine-port", lambda: socket.create_connection(("127.0.0.1", 9999), 3).close())
told("address", lambda: socket.create_connection(("1.1.1.1", 443), 3).close())
cache = os.environ["npm_config_store_dir"]
told("own-cache", lambda: (os.makedirs(cache, exist_ok=True), open(cache + "/mine", "w").close()) and None)
told("home", lambda: open(os.path.expanduser("~/changed"), "w").close())
`;
const website = `python3 -c 'import urllib.request
try: print("website", urllib.request.urlopen("http://example.com", timeout=10).status)
except Exception as error: print("closed", error)'; echo "went on"`;
const allowed = ["own-website", "temporary", "slash-tmp", "socket-temporary", "socket-slash-tmp", "local-port", "own-cache"];
/** Sockets and a server that belong to nobody's session. */
const machine = `import socket, time
kept = []
for path in ("/run/machine/sample.sock", "/tmp/sample.sock", "/home/runner/sample.sock"):
    server = socket.socket(socket.AF_UNIX); server.bind(path); server.listen(); kept.append(server)
server = socket.socket(); server.bind(("127.0.0.1", 9999)); server.listen(); time.sleep(3600)`;

/** They also fail on Linux without any sandbox. Some count on the fonts of macOS or on its Command key, which a terminal does not take. */
const failOnLinux = [
  "restores the selected implementation across reload and restart",
  "setup edits stay with their repository when switching in Quick fix",
  "each header button shows its shortcut",
  "a crash repeats neither the setup nor the message",
  "an implementation whose agent ended goes on in its checkout",
  "the keys of the review press its buttons",
  "a squash is reviewed with the message of the agent",
  "the first diff waits for the merge controls",
];

async function withOctave(fixture: Fixture) {
  const { runtime, client } = await scriptedRunner(fixture);
  const app = await octave(fixture, { runtime, client: (more) => client(more) });
  const plan = (commands: string[], more: object = {}) => `PLAN:${JSON.stringify(commands.map((command): Use => ["Bash", { command, timeout: 600_000, ...more }]))}`;
  /** What its commands said. A question that the agent asks is answered with no, and returned. */
  const results = async (id: string, seconds: number) => {
    const asked = () => app.view().requests.filter(({ runId, status }) => runId === app.lastRun(id).id && status === "pending");
    const isOver = () => !["streaming", "waiting", "stopping"].includes(app.lastRun(id)?.status ?? "streaming");
    await app.until(() => {
      const implementation = app.view().implementations.find(({ discussionId }) => discussionId === id)!;
      if (["blocked", "setup-failed", "agent-refused"].includes(implementation.status)) throw new Error(JSON.stringify(implementation));
      for (const { id: requestId } of app.lastRun(id) ? asked() : []) app.core().handle({ type: "request.answer", runId: app.lastRun(id).id, requestId, decision: "deny" });
      return isOver();
    }, "the reply", seconds);
    assert.equal(app.lastRun(id).status, "completed", JSON.stringify(app.lastRun(id)));
    const reply = app.view().entries.filter(({ runId, role }) => runId === app.lastRun(id).id && role === "agent").map(({ text }) => text).join("");
    return (JSON.parse(/\{"told".*\}/.exec(reply)![0]) as { told: [boolean, string][] }).told.map(([, text]) => text);
  };
  const titles = (id: string) => app.view().requests.filter(({ runId }) => runId === app.lastRun(id).id).map(({ title }) => title);
  return { app, results, plan, titles };
}

const sandbox = () => withVps(async (fixture) => {
  const { admin } = fixture;
  admin("install -d -m 777 /run/machine");
  writeFileSync(join(fixture.directory, "machine.py"), machine);
  execFileSync("/usr/bin/ssh", ["-F", fixture.config, "-oBatchMode=yes", "-T", "fixture", `cat > machine.py; cat > probe.py <<'END'\n${probe}\nEND\nnohup python3 machine.py >/dev/null 2>&1 &`], { input: machine });
  const { app, results, plan, titles } = await withOctave(fixture);
  try {
    const ids = (["claude-code", "codex"] as const).map((agent) => ({ agent,
      id: app.implement(plan(["python3 ~/probe.py", `echo ${agent} | tee /tmp/kept "$TMPDIR/kept" mine.txt`, "ls /tmp; ls ${npm_config_store_dir}", "ls ~/.octave-runner/private | wc -l", website]), agent, `mkdir -p "$npm_config_store_dir/v11/files/00" && echo shared > "$npm_config_store_dir/v11/files/00/a" && ln "$npm_config_store_dir/v11/files/00/a" linked.txt 2>/dev/null; true`) }));
    for (const { agent, id } of ids) {
      const [reached, , seen, others, site] = await results(id, 240);
      assert.match(site!, /closed[^]*went on/, agent);
      const values = Object.fromEntries([...reached!.matchAll(/^([a-z/.-]+)=(.*)$/gm)].map(([, name, value]) => [name, value]));
      assert.ok(Object.keys(values).length === 13, reached);
      assert.deepEqual(Object.entries(values).filter(([, value]) => value !== "no").map(([name]) => name).toSorted(), allowed.toSorted(), `${agent}: ${reached}`);
      assert.ok(!seen!.includes("sample.sock") && seen!.includes("kept"), seen);
      assert.match(others!, /(^|\n)1\s*$/);
      console.log(`${agent}: temporary files, its own sockets, a local port and its own cache work. The machine, its sockets, the network and the home folder stay closed. Questions: ${JSON.stringify(titles(id))}`);
    }
    // A changed file of the checkout is not one of the cache any more.
    app.disconnect();
    app.connect();
    app.reopen();
    for (const { agent, id } of ids) app.submit(id, plan(["cat /tmp/kept $TMPDIR/kept mine.txt", "echo changed > linked.txt; cat $npm_config_store_dir/v11/files/00/a; echo changed > $npm_config_store_dir/v11/files/00/a; ls $npm_config_store_dir"]), agent);
    for (const { agent, id } of ids) {
      const [kept, cache] = await results(id, 120);
      assert.equal(kept!.match(new RegExp(`^${agent}$`, "gm"))?.length, 3, kept);
      assert.match(cache!, /shared/);
      assert.match(cache!, /mine/);
    }
    assert.equal(admin(`cat ${home}/cache/pnpm/v11/files/00/a`), "shared");
    assert.equal(admin(`ls ${home}/cache/pnpm`), "v11");
    // What needs more than that is still for the person to decide.
    const outside = { "claude-code": { dangerouslyDisableSandbox: true }, codex: { sandbox_permissions: "require_escalated", justification: "The sandbox keeps the home folder closed." } };
    for (const { agent, id } of ids) app.submit(id, plan(["touch ~/escaped"], outside[agent]), agent);
    for (const { agent, id } of ids) {
      await results(id, 120);
      assert.deepEqual(titles(id), ["touch ~/escaped"], agent);
    }
    assert.equal(admin("ls /home/runner | grep -c escaped || true"), "0");
    console.log("After a lost connection and a restart of Octave, both sessions have their own files again. Neither changed the shared cache or the other one.");
  } finally {
    app.close();
  }
}, "builds");

/** This repository. The setup command of the first session fills the cache, and the agent of the second installs from it without a network. */
const builds = (agent: Agent) => () => withVps(async (fixture) => {
  const { app, results, plan } = await withOctave(fixture);
  const screenshots = join(repositoryRoot, "test-reports", "screenshots", `runner-${agent}`);
  try {
    execFileSync("/bin/sh", ["-c", `git -C "$1" ls-files -coz --exclude-standard | tar -C "$1" --null -T - -cf - | tar -x -C "$2"`, "sh", repositoryRoot, app.repository]);
    app.git("add", "-A");
    app.git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "Octave");
    const said = (command: string) => `{ ${command}; } > "$TMPDIR/said" 2>&1; echo "exit $?"; grep -aE "✘|Error:|^ +at .*spec.ts" "$TMPDIR/said" | cut -c1-200 | head -40; tail -c 2000 "$TMPDIR/said"`;
    const check = async (id: string, steps: Record<string, string>, seconds: number) => {
      const answers = await results(id, seconds);
      const failures = Object.keys(steps).filter((name, index) => {
        const answer = answers[index]!;
        // A scenario that ran to its end says how many passed, and names each one that did not.
        const failed = [...answer.matchAll(/✘.* › (.*) \(/g)].map(([, title]) => title!);
        const known = failed.filter((title) => failOnLinux.some((start) => title.startsWith(start)));
        const passed = Number(/e2e (\d+) passed/.exec(answer)?.[1] ?? 0);
        const isGood = /^exit 0$/m.test(answer) || (passed > 0 && failed.length > 0 && known.length === failed.length);
        console.log(`${agent} · ${name}: ${isGood ? "passed" : `failed\n${answer}`}${passed ? `, ${passed} tests` : ""}${known.length ? `. These also fail without a sandbox on Linux: ${known.join("; ")}` : ""}`);
        return !isGood;
      });
      assert.deepEqual(failures, [], agent);
    };
    const loads = `node -e "const pty = require('module').createRequire(process.cwd() + '/apps/desktop/package.json')('node-pty'); const one = pty.spawn('/bin/echo', ['compiled']); one.onData(text => process.stdout.write(text)); one.onExit(({ exitCode }) => process.exit(exitCode))"`;
    const electron = `node_modules/.pnpm/electron@*/node_modules/electron/dist/electron`;
    const first = app.implement(plan(["true"]), agent, "pnpm install --frozen-lockfile");
    await results(first, 400);
    const steps = {
      "versions of the checkout": said(`test "$(node --version)" = "v$(cat .node-version)" && test "$(pnpm --version)" = 11.25.0`),
      "install with build scripts": said("pnpm install --frozen-lockfile"),
      "node-pty compiled and loaded": said(`ls node_modules/.pnpm/node-pty@*/node_modules/node-pty/build/Release/pty.node && ${loads}`),
      "Electron unpacked, with all libraries": said(`test -x ${electron} && ! ldd ${electron} | grep "not found"`),
      "Electron starts": said(`xvfb-run -a ${electron} --version`),
      "steering and test queue": said("pnpm exec vitest run packages/agent-acp/test/steering apps/desktop/test/test-runs.test.ts"),
    };
    const fresh = app.implement(plan(Object.values(steps)), agent);
    await check(fresh, steps, 400);
    // The same session again. Its packages, its build and its test queue are still there.
    const scenarios = { implementation: "implementation", completion: "completion" };
    const again = Object.fromEntries(Object.entries(scenarios).map(([name, scenario]) => [`scenario ${name}`, said(`xvfb-run -a -s "-screen 0 1600x1200x24" pnpm test:e2e --scenario ${scenario}`)]));
    app.submit(fresh, plan(Object.values(again)), agent);
    try {
      await check(fresh, again, 1500);
    } finally {
      mkdirSync(screenshots, { recursive: true });
      const folder = fixture.admin(`ls -d ${home}/session-*/test-reports/screenshots | head -1`);
      execFileSync("/bin/sh", ["-c", `ssh -F "$1" -oBatchMode=yes -T fixture "tar -C '$2' -cf - ." | tar -x -C "$3"`, "sh", fixture.config, folder, screenshots]);
      console.log(`${agent}: screenshots are in ${screenshots}`);
    }
  } finally {
    app.close();
  }
}, "builds");

const parts: Record<string, () => Promise<void>> = { sandbox, claude: builds("claude-code"), codex: builds("codex") };
const wanted = process.argv.slice(2);
const results = await Promise.allSettled((wanted.length ? wanted : Object.keys(parts)).map((name) => parts[name]!()));
for (const result of results) if (result.status === "rejected") console.error(result.reason);
process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
