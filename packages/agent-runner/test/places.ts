import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, scenarios, type AgentRun, type SteerableConnection, type SteerableMessage } from "@octave/core";
import type { CommandRunner, NewRemoteRun } from "../../core/src/runners/command.ts";
import { migrations } from "../../core/src/migrations.ts";
import { DiscussionLaunches, discussionRunnerMigration } from "../../core/src/runners/discussions.ts";
import { StandInAgents } from "../../../tests/support/stand-ins.ts";
import { createAgents } from "../src/agents.ts";
import { supervise } from "../src/local-runs.ts";
import type { RunSettings } from "../src/settings.ts";

const program = join(import.meta.dirname, "../src/program.ts");
const packages = join(import.meta.dirname, "../../agent-acp");
const quiet = ["--disable-warning=ExperimentalWarning"];

export type Said = SteerableMessage & Record<string, unknown>;
export interface Followed {
  connection: SteerableConnection;
  said: Said[];
}
type Resume = NonNullable<AgentRun["resume"]>;

/** One way to reach the program that runs an agent. */
export interface Place {
  agents: StandInAgents;
  start(run: AgentRun): Followed;
  /** Octave was closed and is there again. The agent worked on. */
  restart(run: AgentRun, resume: Resume): Followed;
  /** Where the journal of a run is. */
  journal(run: AgentRun): string;
  close(): Promise<void>;
}

async function prepare() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-places-")));
  const agents = await new StandInAgents().open();
  agents.install("claude-code");
  agents.install("codex");
  return { folder, agents };
}

const ends = ["completed", "failed", "cancelled", "paused", "disconnected"];

const followed = (connect: (receive: (message: SteerableMessage) => void) => SteerableConnection): Followed => {
  const said: Said[] = [];
  let isOver = false;
  const connection = connect((message) => {
    // The core lets go of a connection when nothing more can come. Here a test does that, so it can look at what is left.
    if (isOver && message.type === "disconnected") return;
    said.push(message as Said);
    isOver = ends.includes(message.type);
  });
  return { said, connection };
};

export async function thisMac(isLive = false): Promise<Place> {
  const { folder, agents } = await prepare();
  const settings: RunSettings = { profileId: "test", launchId: "test", scenario: "empty", databasePath: join(folder, "octave.db"), logPath: join(folder, "log"), agentFolder: join(folder, "agents"), agents: isLive ? {mode:'live'} : agents.access };
  const open = () => {
    const created = createAgents(new ScriptedAgent({ script: scenarios.empty.script }), settings, () => {}, { onQuota() {} });
    supervise(created.connector, settings, created, program);
    return created.connector;
  };
  let connector = open();
  let current: Followed | undefined;
  return {
    agents,
    start: (run) => (current = followed((receive) => connector.connectSteerable!(run, receive))),
    restart(run, resume) {
      current?.connection.detach!();
      connector = open();
      return (current = followed((receive) => connector.connectSteerable!({ ...connector.resume!(run.connectionId!)!, resume }, receive)));
    },
    journal: (run) => join(folder, "runners", `${run.connectionId}.db`),
    async close() {
      if (existsSync(join(folder, "runners")) && readdirSync(join(folder, "runners")).length > 0) current?.connection.close();
      await current?.connection.ended;
      await agents.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

export interface RunnerPlace extends Place {
  /** The network between Octave and the runner. The agent does not notice. */
  disconnect(): void;
  reconnect(): void;
  contact: boolean[];
  /** The checkout, in which the agent works. */
  project: string;
}

/** Everything of a runner but SSH and its machine: the same program in processes of its own, reached through their input and output. */
export async function aRunner({ kind, isLive = false }: { kind?: NewRemoteRun["kind"]; /** With the real agents of this Mac. */ isLive?: boolean } = {}): Promise<RunnerPlace> {
  const { folder, agents } = await prepare();
  // Those start with the environment of their machine, which knows nothing of the agent that runs a test.
  const env = isLive ? Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CLAUDE|ANTHROPIC|CODEX|OPENAI)/.test(name))) : process.env;
  const project = join(folder, "project");
  mkdirSync(project);
  const journalOf = (id: string) => join(folder, "runs", id, "run.db");
  const streams = new Set<() => void>();
  let isReachable = true;
  const reach = () => {
    if (!isReachable) throw new Error("SSH disconnected");
  };
  const node = (role: string, id: string) => spawn(process.execPath, [...quiet, program, role, journalOf(id)], { env, stdio: ["pipe", "pipe", "inherit"] });
  const host = {
    prepareAgent: async () => (reach(), { project, workspace: join(folder, "brainstorm") }),
    async startRun({ id, kind: usual, run }: NewRemoteRun) {
      reach();
      mkdirSync(join(folder, "runs", id), { recursive: true });
      const child = node("create", id);
      child.stdin.end(JSON.stringify({ run, place: { kind: kind ?? usual, folder: project, project, adapters: packages }, ...(!isLive && { agents: agents.access }) }));
      const code = await new Promise((resolve) => child.on("close", resolve));
      if (code !== 0) throw new Error(`The run could not be created: ${code}`);
      return "started";
    },
    runState: async (id: string) => (reach(), existsSync(journalOf(id)) ? "started" : null),
    cancelRun: async (id: string) => (reach(), existsSync(journalOf(id)) ? "started" : "cancelled"),
    follow(id, onMessage, onClosed) {
      const child = isReachable ? node("serve", id) : undefined;
      let isOpen = true;
      const end = () => {
        streams.delete(end);
        child?.kill();
        if (isOpen) onClosed();
        isOpen = false;
      };
      streams.add(end);
      if (child) createInterface({ input: child.stdout }).on("line", (line) => isOpen && onMessage(JSON.parse(line))).on("close", end);
      else queueMicrotask(end);
      child?.stdin.on("error", () => {});
      return {
        send: (message) => void (isOpen && child?.stdin.write(`${JSON.stringify(message)}\n`)),
        close() {
          isOpen = false;
          end();
        },
      };
    },
  } as Partial<CommandRunner> as CommandRunner;

  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const step of migrations.slice(migrations.indexOf(discussionRunnerMigration)).filter((sql) => /remote_setup|discussion_runners|discussion_sources|discussion_launches|runner_machines|brainstorm_sync/.test(sql))) db.exec(step);
  let launches = new DiscussionLaunches(db);
  const contact: boolean[] = [];
  let current: Followed | undefined;
  const connect = (run: AgentRun) => followed((receive) => launches.connect(run, { pollMs: 50, resolve: () => host, prepare: async () => {} }, receive, (isOnline) => contact.push(isOnline), () => {}) as SteerableConnection);
  return {
    agents, contact, project,
    start(run) {
      if (!launches.checkouts().some(({ discussionId }) => discussionId === run.discussionId)) launches.bind(run.discussionId, "runner");
      launches.stage(run, () => ({ path: "/sample", revision: "base" }));
      return (current = connect(run));
    },
    restart(run, resume) {
      launches.close();
      launches = new DiscussionLaunches(db);
      return (current = connect({ ...launches.resume(run.connectionId!)!, resume }));
    },
    journal: (run) => journalOf(run.connectionId!),
    disconnect() {
      isReachable = false;
      for (const end of [...streams]) end();
    },
    reconnect: () => void (isReachable = true),
    async close() {
      isReachable = true;
      current?.connection.close();
      for (const end = Date.now() + 8000; Date.now() < end && launches.ended().some(({ connection }) => existsSync(journalOf(connection))); ) await new Promise((resolve) => setTimeout(resolve, 50));
      launches.close();
      db.close();
      await agents.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
