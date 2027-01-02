import { buildPackages, claudePackages, machinePackages } from "@octave/contracts";
import type { BuildGroup, OldProgramReason, RunnerAgent, RunnerBuilds, RunnerPackage, RunnerSetupIssue, RunnerProbe, RunnerRequirements, RunnerSetupState, RunnerStorage, RunnerStorageAnswer, RunnerStorageProblem, ProjectTools, ToolProblem } from "@octave/contracts";
import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import type { AttachmentAnswer, AttachmentPart, DeliveryRequest, DeliveryResponse, DiscardAnswer, DiscardRequest, LookRange, RemoteLooks, RemotePath, RemoteRefusal, RunnerPlace, SharedFiles, SnapshotFiles } from "./command.ts";
import { MissingSource, type DiscussionRunners } from "./discussions.ts";
import { SharedConnection, type SshRequest } from "./connection.ts";
import { receiveFile } from "./receive-file.ts";
import { createInterface } from "node:readline";
import type { FromRun } from "../run-output.ts";
import { RunnerAccountError, RunnerRuntimeError, RunnerSetupError, RunnerStorageError, type AgentRunner, type CommandRunner, type Launch, type NewRemoteRun, type RemoteListing, type RemoteRunState, type RunnerRuntime, type RunStream, type Status } from "./command.ts";

const install = `import hashlib, os, sys, tempfile
from pathlib import Path
os.umask(0o077)
root = Path.home() / ".octave-runner"
root.mkdir(exist_ok=True)
source = sys.stdin.buffer.read()
digest = hashlib.sha256(source).hexdigest()
if digest != sys.argv[1]:
    raise ValueError("Incomplete worker")
compile(source, "worker", "exec")
target = root / (digest + ".py")
if not target.exists() or target.read_bytes() != source:
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as file:
        file.write(source)
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, target)
print(digest)`;

/** One word for the shell of the runner. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Node and the adapters are about 250 MB to download. */
const installTimeout = 20 * 60_000;
/** In characters. Longer than the worker, which everything waits for. */
const largeInput = 256_000;
/** In bytes of a file. What a preview of text takes still goes over the shared connection. */
const largeAnswer = 1024 * 1024;

/** How to see that a package is there. A library has another package name on newer systems, and a compiler can be somebody's own. */
const signs: Record<typeof buildPackages[BuildGroup][number], string> = {
  make: "make", "g++": "g++", xvfb: "Xvfb", xauth: "xauth",
  "libgtk-3-0": "libgtk-3.so.0", libnss3: "libnss3.so", libgbm1: "libgbm.so.1", libasound2: "libasound.so.2",
};
const buildSigns = Object.entries(signs).map(([name, sign]) =>
  sign.startsWith("lib") ? `case "$libraries" in *"${sign} "*) ;; *) echo ${name} ;; esac` : `command -v ${sign} >/dev/null || echo ${name}`).join("\n");
const groupOf = (name: RunnerPackage) => (Object.keys(buildPackages) as BuildGroup[]).find((group) => (buildPackages[group] as readonly string[]).includes(name));

export interface SshOptions {
  config?: string | undefined;
  /** Holds the sessions that this one can reach. */
  storage?: string | null;
  /** Where Node, the adapters and the agents belong. It follows the setting, also for a session that is somewhere else. */
  programs?: string | null;
  /** Without it, no agent can be started. */
  runtime?: RunnerRuntime | undefined;
  /** Only for tests: takes the place of the real agents. */
  agents?: object | undefined;
}

export class SshCommands implements CommandRunner, AgentRunner {
  readonly #host: string;
  readonly #source: string;
  readonly #config: string | undefined;
  readonly #connection: SharedConnection;
  readonly #version: string;
  readonly #storage: string | null;
  readonly #programs: string | null;
  readonly #runtime: RunnerRuntime | undefined;
  readonly #agents: object | undefined;
  #ready: Promise<void> | undefined;

  constructor(host: string, source: string, { config, storage = null, programs = null, runtime, agents }: SshOptions = {}) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(host)) throw new Error("Invalid SSH destination");
    this.#host = host;
    this.#source = source;
    this.#config = config;
    this.#connection = SharedConnection.to(host, config);
    this.#storage = storage;
    this.#programs = programs;
    this.#runtime = runtime;
    this.#agents = agents;
    this.#version = createHash("sha256").update(source).digest("hex");
  }

  async #ssh(command: string, input: string, { timeout = 30_000, isLarge = input.length > largeInput }: Pick<SshRequest, "timeout" | "isLarge"> = {}): Promise<string> {
    const child = await this.#connection.start(command, { timeout, isLarge });
    return new Promise((resolve, reject) => {
      let output = "";
      let error = "";
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { error += chunk; });
      child.on("error", reject);
      child.stdin!.on("error", reject);
      child.on("close", code => {
        if (code === 0) return resolve(output);
        if (code === 127) return reject(new RunnerSetupError("Install Python 3 on the runner and retry."));
        if (code === 126) return reject(new RunnerSetupError("Check Python execution permissions on the runner and retry."));
        reject(new Error(error || "SSH disconnected"));
      });
      child.stdin!.end(input);
    });
  }

  protected uploadWorker(source: string) {
    return this.#ssh(`python3 -c '${install}' ${this.#version}`, source);
  }

  async #install() {
    const digest = await this.uploadWorker(this.#source).catch((error: unknown) => {
      if (error instanceof Error && /PermissionError:|No space left on device|Read-only file system|Disk quota exceeded/.test(error.message)) {
        throw new RunnerStorageError("Check free space and write permissions on the runner and retry.");
      }
      throw error;
    });
    if (digest.trim() !== this.#version) throw new RunnerSetupError("Worker verification failed. Check runner storage and retry.");
  }

  #pack(data: object) {
    return JSON.stringify({ ...data, ...(this.#storage !== null && { storage: this.#storage }), ...(this.#programs !== null && { programs: this.#programs }) });
  }

  #notMounted(folder: string | null) {
    return new RunnerRuntimeError({ problem: "not-mounted", detail: folder ?? defaultRunnerFolder }, `The storage folder ${folder} is not available on the runner. Check that its disk is mounted and retry.`);
  }

  async #request<T>(data: object, options?: Pick<SshRequest, "timeout" | "isLarge">): Promise<T> {
    try {
      await (this.#ready ??= this.#install());
      const result = await this.#ssh(`python3 ~/.octave-runner/${this.#version}.py`, this.#pack(data), options);
      const value = JSON.parse(result);
      if (value?.runnerSetupError === "folder") throw this.#notMounted(this.#storage);
      if (value?.runnerSetupError === "git") throw new RunnerSetupError("Install Git on the runner and retry.");
      if (value?.runnerSetupError === "storage") throw new RunnerStorageError("Check free space and write permissions on the runner and retry.");
      if (value?.runnerSetupError === "checkout") throw new RunnerSetupError("Check the selected commit and the runner checkout before retrying.");
      return value;
    } catch (error) {
      this.#ready = undefined;
      throw error;
    }
  }

  /** `current` is the setting, and not the folder of one session. */
  storage(current: string | null) {
    return this.#request<RunnerStorage>({ action: "storage", current, ...(this.#runtime && { runtime: this.#runtime.manifest }) }, { timeout: 60_000 });
  }

  /** Makes the folder when it can, and looks whether a session could work there. */
  async chooseStorage(folder: string): Promise<RunnerStorageAnswer> {
    const { storage, problem, detail } = await this.#request<{ storage?: RunnerStorage; problem?: RunnerStorageProblem; detail?: string }>({ action: "storage", folder });
    if (storage) return { status: "accepted", storage };
    return { status: "rejected", reason: problem ?? "unsupported", ...(detail !== undefined && { detail }) };
  }

  setup(agent: RunnerAgent, install = false) {
    return this.#request<RunnerSetupState>({ action: "setup", agent, install }, { timeout: install ? 230000 : 50000 });
  }

  login(agent: RunnerAgent) {
    if (agent !== "codex" && agent !== "claude") throw Error("Invalid agent");
    const programs = this.#programs === null ? "" : `--programs ${quoted(this.#programs)} `;
    return this.#terminal(`python3 ~/.octave-runner/${this.#version}.py ${programs}${agent}`, agent === "codex");
  }

  #terminal(command: string, browserForward = false) {
    const config = this.#config ? ["-F", this.#config] : [];
    const forward = browserForward ? ["-oExitOnForwardFailure=yes",
      "-L", "127.0.0.1:1455:127.0.0.1:1455", "-L", "[::1]:1455:127.0.0.1:1455"] : ["-oClearAllForwardings=yes"];
    return spawn("/usr/bin/ssh", [...config, "-oBatchMode=yes", "-oConnectTimeout=5", "-oForwardAgent=no",
      "-oForwardX11=no", "-oControlPath=none", "-oServerAliveInterval=10", "-oServerAliveCountMax=2",
      ...forward, "-tt", this.#host, command]);
  }

  // This check must work before Python or the worker exists.
  async #inspect(): Promise<{ requirements: RunnerRequirements; builds: RunnerBuilds }> {
    const result = await this.#ssh(`
      python3 -c 'import sqlite3' >/dev/null 2>&1 || echo python3
      git --version >/dev/null 2>&1 || echo git
      if ! npm --version >/dev/null 2>&1; then
        for cli in codex claude; do
          test -x "$HOME/.octave-runner/cli-$cli/bin/$cli" || test -x ${quoted(this.#programs ?? "")}"/cli-$cli/bin/$cli" || test -x "$HOME/.local/bin/$cli" ||
            command -v "$cli" >/dev/null || { echo npm; break; }
        done
      fi
      command -v bwrap >/dev/null || echo bubblewrap
      command -v socat >/dev/null || echo socat
      command -v rg >/dev/null || echo ripgrep
      libraries=$(/sbin/ldconfig -p 2>/dev/null)
      ${buildSigns}
      test -r /etc/os-release && (. /etc/os-release && echo "system $PRETTY_NAME")
      if ! test -x /usr/bin/apt-get; then echo manual
      elif test "$(id -u)" = 0 || test -x /usr/bin/sudo; then echo apt
      else echo no-sudo; fi`, "");
    const lines = result.trim().split("\n");
    const installer = lines.pop();
    if (installer !== "apt" && installer !== "manual" && installer !== "no-sudo") throw Error("Invalid runner check");
    const isMissing = (name: string) => lines.includes(name);
    const system = lines.find(line => line.startsWith("system "))?.slice(7, 107).trim();
    const builds: RunnerBuilds = { installer, missing: { native: buildPackages.native.filter(isMissing), electron: buildPackages.electron.filter(isMissing) }, ...(system && { system }) };
    const missing = machinePackages.filter(isMissing);
    const sandbox = claudePackages.filter(isMissing);
    return { builds, requirements: missing.length || !sandbox.length ? { installer, missing } : { installer, missing: sandbox, forClaude: true } };
  }

  async checkMachine(): Promise<RunnerProbe> {
    const { requirements, builds } = await this.#inspect();
    if (!requirements.missing.length) return { ...await this.probe(), builds };
    if (requirements.missing.includes("python3") || requirements.missing.includes("git")) {
      return { codex: false, claude: false, requirements };
    }
    // Existing providers remain available even without npm.
    return { ...await this.probe(), requirements, builds };
  }

  /** Either what every agent needs, or the groups for builds that the person has chosen. Never one because of the other. */
  async installRequirements(approved: RunnerPackage[], active = () => true) {
    const { requirements, builds } = await this.#inspect();
    const groups = new Set(approved.map(groupOf).filter(group => group !== undefined));
    const { installer } = requirements;
    const missing = groups.size ? [...groups].flatMap(group => builds.missing[group]) : requirements.missing;
    // Only fixed names from the new check can enter the privileged command.
    if (!active() || installer !== "apt" || !missing.length || !missing.every(name => approved.includes(name))) return;
    // An installation that was cut off goes on until its current step is over, and apt waits for it. What it left half done keeps
    // apt from starting, and only dpkg can finish that. Newer systems have the same libraries under a name with t64.
    return this.#terminal(`
      set -e
      if test "$(id -u)" = 0; then admin=""; else admin=/usr/bin/sudo; fi
      $admin /usr/bin/apt-get update
      packages=""
      for name in ${missing.join(" ")}; do
        case "$name" in lib*) /usr/bin/apt-cache show "$name" 2>/dev/null | grep -q "^Package: $name$" || name="$name"t64 ;; esac
        packages="$packages $name"
      done
      install() { $admin /usr/bin/apt-get install --no-install-recommends --no-remove -y -o DPkg::Lock::Timeout=300 $packages; }
      install || { ls /var/lib/dpkg/updates/* >/dev/null 2>&1 && $admin /usr/bin/dpkg --configure -a && install; }`);
  }

  probe() {
    return this.#request<{ codex: boolean; claude: boolean }>({ action: "probe" });
  }

  start(request: Launch) {
    return this.#request<Status>({ ...request, action: "start" });
  }

  /** One read-only turn. Never transfer a prompt on the strength of the settings screen. */
  async requireSubscription(agent: RunnerAgent) {
    let account = await this.setup(agent);
    if (account === "timeout") account = await this.setup(agent);
    if (account === "timeout") {
      await new Promise(resolve => setTimeout(resolve, 5000));
      account = await this.setup(agent);
    }
    if (account === "storage-missing") throw this.#notMounted(this.#programs);
    if (account !== "verified") throw new RunnerAccountError(account);
  }

  async prepareAgent(session: string) {
    const { manifest, files } = this.#needRuntime();
    const ask = (missing: Partial<RunnerRuntime["files"]>) =>
      this.#request<{ wanted: (keyof RunnerRuntime["files"])[] } | RunnerSetupIssue | { project: string; workspace: string }>({ action: "prepare-agent", session, runtime: manifest, files: missing }, { timeout: installTimeout });
    let answer = await ask({});
    if ("wanted" in answer) answer = await ask(Object.fromEntries(answer.wanted.map((name) => [name, files[name]])));
    if ("problem" in answer) throw new RunnerRuntimeError(answer);
    if ("wanted" in answer) throw new Error("The runner did not take the program");
    return answer;
  }

  async prepareTools(session: string, without: string[]) {
    const answer = await this.#request<ProjectTools | { failed: ToolProblem[] } | RunnerSetupIssue>({ action: "prepare-tools", session, without, runtime: this.#needRuntime().manifest }, { timeout: installTimeout });
    if ("problem" in answer) throw answer.problem === "not-mounted" ? this.#notMounted(this.#programs) : new RunnerRuntimeError(answer);
    return answer;
  }

  tidy() {
    return this.#request<(OldProgramReason | "busy")[]>({ action: "tidy", runtime: this.#needRuntime().manifest }, { timeout: installTimeout });
  }

  startRun(request: NewRemoteRun) {
    return this.#request<RemoteRunState>({ ...request, action: "start-agent", runtime: this.#needRuntime().manifest, ...(this.#agents && { agents: this.#agents }) }, { timeout: 60_000 });
  }

  runState(id: string) {
    return this.#request<RemoteRunState | "starting" | null>({ action: "agent-state", id });
  }

  cancelRun(id: string) {
    return this.#request<RemoteRunState>({ action: "cancel-agent", id });
  }

  #needRuntime() {
    if (!this.#runtime) throw new Error("The program for agents is missing");
    return this.#runtime;
  }

  follow(id: string, onMessage: (message: FromRun) => void, onClosed: () => void): RunStream {
    let child: ChildProcess | undefined;
    let isClosed = false;
    const waiting: string[] = [];
    const write = (line: string) => (child ? child.stdin!.write(line) : waiting.push(line));
    const end = () => {
      if (isClosed) return;
      isClosed = true;
      onClosed();
    };
    // When the programs of the run are gone, others can read it.
    write(this.#pack({ id, ...(this.#runtime && { runtime: this.#runtime.manifest }) }) + "\n");
    const start = async () => {
      await (this.#ready ??= this.#install());
      if (isClosed) return;
      const started = await this.#connection.start(`python3 ~/.octave-runner/${this.#version}.py --serve`, { stdio: ["pipe", "pipe", "ignore"] });
      if (isClosed) return void started.kill();
      child = started;
      child.on("error", end);
      child.stdin!.on("error", () => {});
      // Everything that arrived is read before the end counts.
      createInterface({ input: child.stdout! }).on("line", (line) => {
        if (isClosed) return;
        let message: FromRun;
        try {
          message = JSON.parse(line);
        } catch {
          // The connection broke in the middle of a line.
          return;
        }
        onMessage(message);
      }).on("close", end);
      for (const line of waiting.splice(0)) child.stdin!.write(line);
    };
    start().catch(() => {
      this.#ready = undefined;
      end();
    });
    return {
      send: (message) => void (isClosed || write(JSON.stringify(message) + "\n")),
      close: () => {
        isClosed = true;
        child?.kill();
      },
    };
  }

  ask(request: Launch, title: string) {
    return this.#request<Status>({ ...request, title, action: "ask" });
  }

  reply(id: string, call: string, response: { text: string; isError: boolean }) {
    return this.#request<boolean>({ action: "reply", id, call, response });
  }

  async answer(id: string, allow: boolean) {
    const pending = await this.status(id);
    if (!pending || pending.state !== "waiting") return pending;
    if (!/^[a-f0-9]{64}$/.test(pending.version)) throw new Error("Invalid worker version");
    const response = await this.#ssh(`python3 ~/.octave-runner/${pending.version}.py`,
      this.#pack({ action: "answer", id, allow }));
    return JSON.parse(response) as Status;
  }

  async checkout(repository: string, session: string, cwd: string, commit: string, implementation = false) {
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Expected a commit ID");
    const existing = await this.#request<string | null>({ action: "base", repository, session, implementation });
    if (existing === commit) return;
    if (existing !== null) throw new MissingSource();
    const pack = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn("git", ["--no-replace-objects", "pack-objects", "--stdout", "--revs"], { cwd });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.stderr.resume();
      child.on("error", reject);
      child.stdin.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new MissingSource()));
      child.stdin.end(commit + "\n");
    });
    const actual = await this.#request<string>({ action: "checkout", repository, session, commit, implementation, pack: pack.toString("base64") });
    if (actual !== commit) throw new Error("Unexpected remote checkout");
  }

  brainstorm(session: string, change?: { expected: SharedFiles; next: SharedFiles }) {
    return this.#request<SharedFiles | false>({ action: "brainstorm", session, change }, { timeout: 120000 });
  }

  attach(session: string, part: AttachmentPart) {
    return this.#request<AttachmentAnswer>({ ...part, action: "attach", session }, { timeout: 120000 });
  }

  look<Look extends keyof RemoteLooks>(session: string, look: Look, target: RemotePath, range?: LookRange) {
    const isLarge = look === "content" && range!.limit > largeAnswer;
    // A large image takes as long as the network needs. A dead connection is noticed much earlier.
    return this.#request<RemoteLooks[Look] | RemoteRefusal>({ ...target, ...range, action: "look", session, look }, { timeout: isLarge ? 10 * 60_000 : 60_000, isLarge });
  }

  async fetchFile(session: string, target: RemotePath, to: string, signal: AbortSignal) {
    try {
      await (this.#ready ??= this.#install());
      signal.throwIfAborted();
      const child = await this.#connection.start(`python3 ~/.octave-runner/${this.#version}.py`, { isLarge: true });
      const answer = await receiveFile(child, this.#pack({ ...target, action: "send-file", session }), to, signal);
      if ("runnerSetupError" in answer) throw this.#notMounted(this.#storage);
      return answer;
    } catch (error) {
      this.#ready = undefined;
      throw error;
    }
  }

  handoff(session: string, pages: string[]) {
    return this.#request<boolean>({ action: "handoff", session, pages });
  }

  snapshot(session: string) {
    return this.#request<SnapshotFiles | "too-large" | "unsupported">({ action: "snapshot", session }, { timeout: 120000, isLarge: true });
  }

  delivery(session: string, request: DeliveryRequest) {
    return this.#request<DeliveryResponse>({ ...request, action: "delivery", session }, { timeout: 120000, ...(request.operation === "export" && { isLarge: true }) });
  }

  discard(session: string, request: DiscardRequest) {
    return this.#request<DiscardAnswer>({ ...request, action: "discard", session }, { timeout: 120000 });
  }

  review(session: string) {
    return this.#request<{ head: string; tree: string; patch: string }>({ action: "review", session });
  }

  listing(session: string, path?: string) {
    return this.#request<RemoteListing>({ action: "review", session, listing: true, path });
  }

  status(id: string, after = 0) {
    return this.#request<Status | null>({ action: "status", id, after });
  }

  cancel(id: string) {
    return this.#request<Status>({ action: "cancel", id });
  }
}

/** The folder of the runner itself, as the worker names it. */
export const defaultRunnerFolder = "~/.octave-runner";

/** `readAttachment` returns a file of the message as it is on this Mac. */
export function sshDiscussions(resolve: (place: RunnerPlace) => Promise<SshCommands>, readAttachment: NonNullable<DiscussionRunners["readAttachment"]>): DiscussionRunners {
  return {
    resolve,
    readAttachment,
    pin(paths) {
      if (paths.length !== 1) return;
      const path = paths[0]!;
      try {
        const revision = execFileSync("git", ["--no-replace-objects", "rev-parse", "--verify", "HEAD^{commit}"],
          { cwd: path, encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
        if (/^[a-f0-9]{40}$/.test(revision)) return { path, revision };
      } catch {
        return;
      }
    },
    async prepare(place, selection, source) {
      if (!source) throw new MissingSource();
      const agent = selection.backendId === "claude-code" ? "claude" : selection.backendId;
      if (agent !== "codex" && agent !== "claude") throw new RunnerAccountError("missing");
      const client = await resolve(place);
      await client.requireSubscription(agent);
      const repository = createHash("sha256").update(source.path).digest("hex");
      await client.checkout(repository, place.session, source.path, source.revision, source.implementation);
    },
  };
}
