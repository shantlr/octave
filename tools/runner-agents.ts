import { release, stopChild, type Cleanup } from "../tests/support/lifetime.ts";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect as connectTo, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { readRuntime } from "../packages/agent-runner/src/runtime.ts";
import type { AgentAccess } from "../packages/agent-runner/src/settings.ts";
import { FakeClaude } from "../packages/agent-acp/test/steering/fake-claude.ts";
import { FakeCodex } from "../packages/agent-acp/test/steering/fake-codex.ts";
import { StandInAgents, withoutNote } from "../tests/support/stand-ins.ts";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { repositoryRoot } from "./launch.ts";
import type { Fixture } from "./vps-fixture.ts";

export const workerSource = readFileSync(join(repositoryRoot, "packages/core/src/runners/worker.py"), "utf8");
const home = "/home/runner";
const folder = `${home}/stand-in`;
/** The connections of a check belong to somebody else, because the worker removes nothing while an unknown one of its own user is open. */
const tunnels = "/home/tunnels";
export const systemFolder = `${home}/.octave-runner`;

/** Only says who is signed in. The agents themselves come with the adapters. */
const accountCli = `#!/usr/bin/python3
import json, sys
if sys.argv[1:] == ["auth", "status"]:
    print(json.dumps(dict(loggedIn=True, authMethod="claude.ai", apiProvider="firstParty", subscriptionType="pro")))
elif sys.argv[1] == "app-server":
    input()
    print(json.dumps(dict(id=1, result={})), flush=True)
    input()
    input()
    print(json.dumps(dict(id=2, result=dict(requiresOpenaiAuth=True, account=dict(type="chatgpt", planType="plus")))), flush=True)
`;

/** The program as the desktop app brings it along. */
export async function builtRuntime(directory: string) {
  await build({
    configFile: false, logLevel: "warn", root: repositoryRoot, ssr: { noExternal: true },
    build: { ssr: true, outDir: directory, emptyOutDir: false, target: "node24", rolldownOptions: { input: { runner: join(repositoryRoot, "packages/agent-runner/src/program.ts") }, output: { format: "es", entryFileNames: "[name].js", codeSplitting: false } } },
  });
  return readRuntime(join(directory, "runner.js"), join(repositoryRoot, "packages/agent-runner/runtime/package-lock.json"), join(repositoryRoot, "patches"));
}

/** One message to an agent, played by a check. */
export interface Turn {
  /** Without what Octave says around it. */
  text: string;
  prompt: string;
  /** Where the agent works. */
  cwd: string;
  /** The session that it goes on with. */
  resumed: string | undefined;
  agent: FakeClaude | FakeCodex;
  say(text: string): void;
  /** Waits for a message that comes while the agent works, and reads it into this turn. */
  reads(): Promise<string>;
  /** Runs a command of the agent in its folder. */
  sh(command: string): string;
}

/** The real program and the real adapters on the runner, above agents that a check plays on this Mac. */
export async function runnerAgents({ config, directory, admin, cleanup: teardown }: Fixture, { play, isEmpty = false, hasAccounts = false }: { play?: (turn: Turn) => Promise<void> | void; /** Nothing of Octave is installed yet. */ isEmpty?: boolean; /** Somebody signed in there already. */ hasAccounts?: boolean } = {}) {
  const agents = await new StandInAgents().open();
  const cleanup: Cleanup[] = [() => agents.close()];
  try {
    const result = await setup();
    teardown.push(result.close);
    return result;
  } catch (error) {
    await release(cleanup.reverse(), [error]);
    throw error;
  }

  async function setup() {
    const runtime = await builtRuntime(directory);
    const { node, adapters } = runtime.manifest;
    const ssh = (command: string, input = "") => execFileSync("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-oClearAllForwardings=yes", "-T", "fixture", command], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    const put = (path: string, content: string) => ssh(`mkdir -p "$(dirname '${path}')" && cat > '${path}' && chmod 700 '${path}'`, content);
    const parts = [`node-${node.version}`, `adapters-${adapters}`];
    const isCached = admin("test -d /runtime && echo yes || true") === "yes";
    if (!isEmpty && isCached) admin(`for part in ${parts.join(" ")}; do test ! -d /runtime/$part || { mkdir -p ${systemFolder} && cp -a /runtime/$part ${systemFolder}/; }; done; test ! -d ${systemFolder} || chown -R runner ${systemFolder}`);
    if (!hasAccounts) for (const name of ["claude", "codex"]) put(`${home}/.local/bin/${name}`, accountCli);
    put(`${folder}/bridge.ts`, readFileSync(join(repositoryRoot, "packages/agent-acp/test/steering/bridge.ts"), "utf8"));
    put(`${folder}/bridge`, `#!/bin/sh\nfor node in ${systemFolder} /data/octave; do test ! -x $node/node-${node.version}/bin/node || exec $node/node-${node.version}/bin/node ${folder}/bridge.ts "$@"; done\n`);
    for (const name of ["claude", "codex"]) put(`${folder}/home/bin/${name}`, "#!/bin/sh\nexit 1\n");
    const sockets = { "claude-code": `${tunnels}/claude.sock`, codex: `${tunnels}/codex.sock` };
    admin(`id tunnels >/dev/null 2>&1 || { useradd -m -s /bin/sh tunnels && passwd -d tunnels >/dev/null && chmod 755 ${tunnels} && cp -r ${home}/.ssh ${tunnels}/ && chown -R tunnels ${tunnels}; }`);
    const access: AgentAccess = { mode: "stand-in", bridge: `${folder}/bridge`, home: `${folder}/home`, sockets };

    let tunnel: ChildProcess | undefined;
    /** Again after a restart of the machine. */
    async function connect() {
      if (tunnel) await stopChild(tunnel);
      for (let attempt = 0; ; attempt++) {
        try {
          admin(`rm -f ${Object.values(sockets).join(" ")}`);
          ssh("true");
          break;
        } catch (error) {
          if (attempt > 40) throw error;
          await delay(100);
        }
      }
      const forwards = (["claude-code", "codex"] as const).flatMap((id) => ["-R", `${sockets[id]}:${agents.access.sockets[id]}`]);
      tunnel = spawn("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-oExitOnForwardFailure=yes", "-T", "-oServerAliveInterval=10", "-l", "tunnels", ...forwards, "fixture", "cat"], { stdio: ["pipe", "ignore", "ignore"] });
      admin(`timeout 10 sh -c 'until test -S ${sockets.codex}; do sleep .05; done'`);
    }
    // The remote cat sees EOF even when the worker cannot run cleanup.
    cleanup.push(() => tunnel && stopChild(tunnel));
    await connect();

    // The tools of Octave have a server on the runner, and the agents that call them play here.
    const children = new Set<ChildProcess>();
    const forwarded = new Map<string, Promise<{ port: number; child: ChildProcess }>>();
    const forward = (port: string) => {
      if (!forwarded.has(port)) forwarded.set(port, (async () => {
        const probe = createServer().listen(0, "127.0.0.1");
        await once(probe, "listening");
        const local = (probe.address() as AddressInfo).port;
        await probe[Symbol.asyncDispose]();
        const child = spawn("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-oExitOnForwardFailure=yes", "-T", "-oServerAliveInterval=10", "-l", "tunnels", "-L", `127.0.0.1:${local}:127.0.0.1:${port}`, "fixture", "cat"], { stdio: ["pipe", "ignore", "ignore"] });
        children.add(child);
        for (let attempt = 0; attempt < 100; attempt++) {
          const isOpen = await new Promise<boolean>((resolve) => {
            const socket = connectTo(local, "127.0.0.1", () => (socket.destroy(), resolve(true))).on("error", () => resolve(false));
          });
          if (isOpen) return { port: local, child };
          await delay(50);
        }
        throw Error("SSH tunnel did not open");
      })());
      return forwarded.get(port)!;
    };
    const fetchHere = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "127.0.0.1") url.port = String((await forward(url.port)).port);
      return fetchHere(url, init);
    };

    let isClosed = false;
    cleanup.push(async () => {
      isClosed = true;
      globalThis.fetch = fetchHere;
      const results = await Promise.allSettled(forwarded.values());
      await release(Array.from(children, (child) => () => stopChild(child)), results.flatMap((result) => result.status === "rejected" ? [result.reason] : []));
    });
    if (play) agents.onAgent = (agent) => {
      if (agent instanceof FakeCodex) agent.loadsTools = true;
      void perform(agent, play, () => isClosed, (cwd, command) => ssh(`cd '${cwd}' && ${command}`)).catch((error: unknown) => {
        if (!isClosed) console.error("A played agent failed:", error);
        agent.crash();
      });
    };
    const options = { runtime, agents: access } satisfies SshOptions;
    const client = (more: SshOptions = {}, source = workerSource) => new SshCommands("fixture", source, { config, ...options, ...more });
    if (!isEmpty) {
      await client().prepareAgent("fixture");
      // For the next checks. Several can do this at once.
      if (isCached) admin(`find /runtime -mindepth 1 -maxdepth 1 -mtime +14 -exec rm -rf {} +; for part in ${parts.join(" ")}; do test -d /runtime/$part || { cp -a ${systemFolder}/$part /runtime/$part.$$ && touch /runtime/$part.$$ && mv -T /runtime/$part.$$ /runtime/$part 2>/dev/null || rm -rf /runtime/$part.$$; }; done`);
    }
    return {
      agents, access, runtime, options, connect, ssh, client,
      close: () => release(cleanup.splice(0).reverse()),
    };
  }
}

/** Lets an agent answer each message by itself, one after the other. */
async function perform(agent: FakeClaude | FakeCodex, play: (turn: Turn) => Promise<void> | void, isClosed: () => boolean, run: (cwd: string, command: string) => string) {
  let heard = 0;
  let steered = 0;
  const nextOf = async <Item>(list: readonly Item[], index: number) => {
    while (list.length <= index) {
      if (isClosed()) return undefined;
      await delay(20);
    }
    return list[index]!;
  };
  for (;;) {
    if (agent instanceof FakeCodex) {
      const start = await nextOf(agent.starts, heard++);
      if (!start) return;
      const cwd = String(agent.thread["cwd"]);
      const reads = async () => {
        const steer = (await nextOf(agent.steers, steered++))!;
        agent.records(steer);
        return steer.text;
      };
      agent.records(start);
      await play({ agent, text: withoutNote(start.text), prompt: start.text, cwd, resumed: agent.resumed, reads, say: (text) => agent.says(start.turnId, text), sh: (command) => run(cwd, command) });
      agent.completes(start.turnId, agent.interrupts.length ? "interrupted" : "completed");
    } else {
      const message = await nextOf(agent.received, heard++);
      if (!message) return;
      const messages = [message];
      const reads = async () => {
        const steer = (await nextOf(agent.received, heard++))!;
        agent.folds(steer);
        messages.push(steer);
        return steer.text;
      };
      agent.takes(message);
      agent.init();
      await play({ agent, text: withoutNote(message.text), prompt: message.text, cwd: agent.folder, resumed: agent.resumed, reads, say: (text) => agent.says(text), sh: (command) => run(agent.folder, command) });
      if (agent.interrupts.length) agent.aborted(messages, 10);
      else agent.result(messages, 10);
      agent.idle();
    }
  }
}
