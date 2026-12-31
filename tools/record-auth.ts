import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { checkSubscription, observe, replay, type Step, type Trace } from "./auth-trace.ts";
import { sshOptions } from "./auth-ssh.ts";
import { withVps } from "./vps-fixture.ts";
import { checkVps, playVpsTest } from "../packages/agent-acp/live/vps.ts";
import { builtRuntime, runnerAgents, workerSource } from "./runner-agents.ts";

interface Agent {
  provider: Trace["provider"];
  real: Record<Exclude<Step, "browser-login">, string>;
  simulate: string;
  verifySimulation?(run: (command: string) => number | null): void;
  instructions: string;
  login(config: string, interactive: boolean, signal: AbortSignal): Promise<number | null>;
}

async function rehearse(provider: Trace["provider"]) {
  const cases: [string, number[], Trace["outcome"], Step[]][] = [
    ["existing", [0, 0], "signed-in", ["detect", "status"]],
    ["expired", [0, 1, 1, 1], "not-confirmed", ["detect", "status", "browser-login", "recheck"]],
    ["lost approval reply", [0, 1, 255, 255, 0], "signed-in", ["detect", "status", "browser-login", "recheck", "recheck"]],
    ["verification timed out", [0, 124, 124, 124], "check-failed", ["detect", "status", "status", "status"]],
    ["installation interrupted", [1, 255, 0, 0], "signed-in", ["detect", "install", "detect", "status"]],
    ["connection lost", [255, 255, 255], "unreachable", ["detect", "detect", "detect"]],
  ];
  for (const [name, codes, expected, steps] of cases) {
    const trace = await observe("rehearsal", () => codes.shift() ?? null, provider);
    assert.equal(trace.provider, provider);
    assert.equal(trace.outcome, expected, name);
    const played: Step[] = [];
    await replay(trace.events, step => played.push(step), 0);
    assert.deepEqual(played, steps, name);
  }
  console.log("Six simulated recovery scenarios passed.");
}

async function liveAgents(config: string, directory: string) {
  const runtime = await builtRuntime(directory);
  return { runtime, client: (more: SshOptions = {}, source = workerSource) => new SshCommands("fixture", source, { config, runtime, ...more }) };
}

async function main(agent: Agent, interrupts: AbortController) {
  const choice = process.argv[2] ?? "--rehearse";
  const test = choice === "--live" || choice === "--rehearse" ? process.argv[3] : undefined;
  const smoke = test === "--smoke";
  const decision = test === "--decision";
  const workflow = test === "--workflow" || decision;
  if (!["--rehearse", "--preflight", "--live"].includes(choice) || process.argv.length > (smoke || workflow ? 4 : 3)) {
    console.error("Use --rehearse, --preflight or --live. Add --smoke, --decision or --workflow to --live or --rehearse.");
    process.exitCode = 1;
    return;
  }
  const mode = choice === "--live" ? "live" : choice === "--preflight" ? "preflight" : "rehearsal";
  if (mode === "live" && (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)) {
    console.error("Open a private interactive terminal without redirection for browser sign-in.");
    process.exitCode = 1;
    return;
  }
  const { provider, real, simulate } = agent;
  if (mode === "rehearsal") await rehearse(provider);
  console.log("Preparing a disposable Docker SSH host…");
  let trace: Trace | undefined;
  await withVps(async (fixture) => {
    const { config, directory } = fixture;
    const client = new SshCommands("fixture", workerSource, { config });
    if ((await client.probe())[provider]) throw Error("Expected an empty fixture");
    const commands = mode === "rehearsal" ? { ...real, install: simulate } : real;
    const quiet = (command: string, timeout = 30000) => spawnSync("/usr/bin/ssh",
      [...sshOptions(config), "-oClearAllForwardings=yes", "-T", "fixture", command],
      { stdio: "ignore", timeout }).status;
    trace = await observe(mode, async step => {
      interrupts.signal.throwIfAborted();
      if (step === "browser-login") {
        if (mode === "preflight") throw Error("Unexpected login");
        if (mode === "live") console.log(agent.instructions);
        const code = await agent.login(config, mode === "live", interrupts.signal);
        if (code === 255) console.log("SSH disconnected. Checking whether sign-in finished.");
        return code;
      }
      console.log(step);
      const code = quiet(commands[step], step === "install" ? 180000 : 30000);
      if (code !== 0) console.log(step === "detect" && code === 1 ? "CLI not installed yet" :
        step === "status" && code === 1 ? "Sign-in required" : "Exit " + code);
      return code;
    }, provider);
    if (trace.outcome === "signed-in") {
      trace.subscription = await checkSubscription(() => client.setup(provider));
      const { state } = trace.subscription;
      if (mode === "rehearsal") assert.equal(state, "verified");
      if (state !== "verified") process.exitCode = 1;
      else if (smoke || workflow) {
        console.log("Subscription verified. Starting the Docker test.");
        const isRehearsal = mode === "rehearsal";
        const hasFixedTest = provider === "claude" && (isRehearsal || quiet("bwrap --ro-bind / / --unshare-user --unshare-net /bin/true") !== 0);
        const played = isRehearsal ? await runnerAgents(fixture, { play: playVpsTest, hasAccounts: true }) : undefined;
        const agents = played ?? await liveAgents(config, directory);
        try {
          await checkVps(fixture, agents, provider, smoke ? "smoke" : decision ? "decision" : "workflow", { isRehearsal, hasFixedTest, signal: interrupts.signal });
        } finally {
          await played?.close();
        }
      }
    }
    if (mode === "rehearsal") {
      assert.equal(trace.outcome, "signed-in");
      assert.deepEqual(trace.events.map(event => event.step), ["detect", "install", "detect", "status", "browser-login", "recheck"]);
      assert.ok(!JSON.stringify(trace).includes("private-fixture"));
      agent.verifySimulation?.(quiet);
    }
  }, true);
  if (!trace) throw Error("No trace");
  const folder = new URL("../test-reports/auth/", import.meta.url);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = provider + "-" + mode + "-" + Date.now() + ".json";
  writeFileSync(new URL(file, folder), JSON.stringify(trace, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Docker fixture removed. Safe trace saved in test-reports/auth/" + file);
  console.log("Sign-in outcome: " + trace.outcome + " (" + mode + ")");
  if (trace.subscription) console.log("Subscription check: " + trace.subscription.state +
    ((smoke || workflow) && trace.subscription.state === "verified" ? "." : ". No agent prompt was sent."));
  if (provider === "claude" && trace.events.at(-1)?.exit === 3 && trace.outcome === "check-failed") {
    console.log("Claude Code reported a different sign-in method. No agent request was sent.");
  }
  if (provider === "codex" && trace.outcome === "not-confirmed" && trace.events.some(event => event.step === "browser-login" && event.exit === 255)) {
    console.log("Check Docker and close any other Codex sign-in using localhost port 1455 before retrying.");
  }
  if (trace.outcome !== "signed-in" && trace.outcome !== "installed") process.exitCode = 1;
}

export async function recordAuth(agent: Agent) {
  // Give the fixture's finally block a chance to remove the container on interruption.
  const interrupts = new AbortController();
  const interrupt = () => interrupts.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await main(agent, interrupts);
  } catch (error) {
    if (process.argv[2] === "--rehearse" && ["--smoke", "--workflow", "--decision"].includes(process.argv[3] ?? "")) throw error;
    if (interrupts.signal.aborted) console.error("Sign-in cancelled.");
    else console.error("Authentication check stopped. Check local Docker availability and retry. No terminal output is needed.");
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
