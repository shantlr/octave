import { claudePackages, machinePackages } from "@octave/contracts";
import type { RunnerAgent, RunnerPackage, RunnerProbe, RunnerRequirements, RunnerSetupState, RunnerStorage, RunnerStorageAnswer, RunnerStorageProblem } from "@octave/contracts";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import type { AttachmentAnswer, AttachmentPart, DeliveryRequest, DeliveryResponse, DiscardAnswer, DiscardRequest, RunnerPlace, SharedFiles, SnapshotFiles } from "./command.ts";
import { MissingSource, type DiscussionRunners } from "./discussions.ts";
import { RunnerAccountError, RunnerSetupError, RunnerStorageError, type CommandRunner, type Launch, type RemoteListing, type Status } from "./command.ts";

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

export class SshCommands implements CommandRunner {
  readonly #host: string;
  readonly #source: string;
  readonly #config: string | undefined;
  readonly #version: string;
  readonly #storage: string | null;
  #ready: Promise<void> | undefined;

  /** `storage` holds the sessions that this one can reach. */
  constructor(host: string, source: string, config?: string, storage: string | null = null) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(host)) throw new Error("Invalid SSH destination");
    this.#host = host;
    this.#source = source;
    this.#config = config;
    this.#storage = storage;
    this.#version = createHash("sha256").update(source).digest("hex");
  }

  #ssh(command: string, input: string, timeout = 30000): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = this.#config ? ["-F", this.#config] : [];
      const child = spawn("/usr/bin/ssh", [...args, "-oBatchMode=yes", "-oConnectTimeout=5",
        "-oForwardAgent=no", "-oClearAllForwardings=yes", "-T", this.#host, command], { timeout });
      let output = "";
      let error = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { error += chunk; });
      child.on("error", reject);
      child.stdin.on("error", reject);
      child.on("close", code => {
        if (code === 0) return resolve(output);
        if (code === 127) return reject(new RunnerSetupError("Install Python 3 on the runner and retry."));
        if (code === 126) return reject(new RunnerSetupError("Check Python execution permissions on the runner and retry."));
        reject(new Error(error || "SSH disconnected"));
      });
      child.stdin.end(input);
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
    return JSON.stringify(this.#storage === null ? data : { ...data, storage: this.#storage });
  }

  async #request<T>(data: object, timeout?: number): Promise<T> {
    try {
      await (this.#ready ??= this.#install());
      const result = await this.#ssh(`python3 ~/.octave-runner/${this.#version}.py`, this.#pack(data), timeout);
      const value = JSON.parse(result);
      if (value?.runnerSetupError === "folder") throw new RunnerSetupError(`The storage folder ${this.#storage} is not available on the runner. Check that its disk is mounted and retry.`);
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
    return this.#request<RunnerStorage>({ action: "storage", current });
  }

  /** Makes the folder when it can, and looks whether a session could work there. */
  async chooseStorage(folder: string): Promise<RunnerStorageAnswer> {
    const { storage, problem, detail } = await this.#request<{ storage?: RunnerStorage; problem?: RunnerStorageProblem; detail?: string }>({ action: "storage", folder });
    if (storage) return { status: "accepted", storage };
    return { status: "rejected", reason: problem ?? "unsupported", ...(detail !== undefined && { detail }) };
  }

  setup(agent: RunnerAgent, install = false) {
    return this.#request<RunnerSetupState>({ action: "setup", agent, install }, install ? 230000 : 50000);
  }

  login(agent: RunnerAgent) {
    if (agent !== "codex" && agent !== "claude") throw Error("Invalid agent");
    return this.#terminal(`python3 ~/.octave-runner/${this.#version}.py ${agent}`, agent === "codex");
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
  async requirements(): Promise<RunnerRequirements> {
    const result = await this.#ssh(`
      python3 -c 'import sqlite3' >/dev/null 2>&1 || echo python3
      git --version >/dev/null 2>&1 || echo git
      if ! npm --version >/dev/null 2>&1; then
        for cli in codex claude; do
          test -x "$HOME/.octave-runner/cli-$cli/bin/$cli" || test -x "$HOME/.local/bin/$cli" ||
            command -v "$cli" >/dev/null || { echo npm; break; }
        done
      fi
      command -v bwrap >/dev/null || echo bubblewrap
      command -v socat >/dev/null || echo socat
      command -v rg >/dev/null || echo ripgrep
      if ! test -x /usr/bin/apt-get; then echo manual
      elif test "$(id -u)" = 0 || test -x /usr/bin/sudo; then echo apt
      else echo no-sudo; fi`, "");
    const lines = result.trim().split("\n");
    const installer = lines.pop();
    if (installer !== "apt" && installer !== "manual" && installer !== "no-sudo") throw Error("Invalid runner check");
    const missing = machinePackages.filter(name => lines.includes(name));
    if (missing.length) return { installer, missing };
    const sandbox = claudePackages.filter(name => lines.includes(name));
    return sandbox.length ? { installer, missing: sandbox, forClaude: true } : { installer, missing };
  }

  async checkMachine(): Promise<RunnerProbe> {
    const requirements = await this.requirements();
    if (!requirements.missing.length) return this.probe();
    if (requirements.missing.includes("python3") || requirements.missing.includes("git")) {
      return { codex: false, claude: false, requirements };
    }
    // Existing providers remain available even without npm.
    return { ...await this.probe(), requirements };
  }

  async installRequirements(approved: RunnerPackage[], active = () => true) {
    const { installer, missing } = await this.requirements();
    // Only fixed names from the new check can enter the privileged command.
    if (!active() || installer !== "apt" || !missing.length || !missing.every(name => approved.includes(name))) return;
    return this.#terminal(`
      set -e
      if test "$(id -u)" = 0; then admin=""; else admin=/usr/bin/sudo; fi
      $admin /usr/bin/apt-get update
      $admin /usr/bin/apt-get install --no-install-recommends --no-remove -y ${missing.join(" ")}`);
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
    if (account !== "verified") throw new RunnerAccountError(account);
  }

  async startAgent(request: Parameters<NonNullable<CommandRunner["startAgent"]>>[0]) {
    const existing = await this.status(request.id);
    if (existing) return existing;
    await this.requireSubscription(request.agent);
    return this.#request<Status>({ ...request, action: "start" });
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
    return this.#request<SharedFiles | false>({ action: "brainstorm", session, change }, 120000);
  }

  attach(session: string, part: AttachmentPart) {
    return this.#request<AttachmentAnswer>({ ...part, action: "attach", session }, 120000);
  }

  handoff(session: string, pages: string[]) {
    return this.#request<boolean>({ action: "handoff", session, pages });
  }

  snapshot(session: string) {
    return this.#request<SnapshotFiles | "too-large" | "unsupported">({ action: "snapshot", session }, 120000);
  }

  delivery(session: string, request: DeliveryRequest) {
    return this.#request<DeliveryResponse>({ ...request, action: "delivery", session }, 120000);
  }

  discard(session: string, request: DiscardRequest) {
    return this.#request<DiscardAnswer>({ ...request, action: "discard", session }, 120000);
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
    async prepare(place, selection, _prompt, source) {
      if (!source) throw new MissingSource();
      const agent = selection.backendId === "claude-code" ? "claude" : selection.backendId;
      if (agent !== "codex" && agent !== "claude") throw new RunnerAccountError("missing");
      const client = await resolve(place);
      await client.requireSubscription(agent);
      const repository = createHash("sha256").update(source.path).digest("hex");
      await client.checkout(repository, place.session, source.path, source.revision, source.implementation);
      return { agent };
    },
  };
}
