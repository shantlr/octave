import { execFile, spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const ssh = "/usr/bin/ssh";
/** These come before the settings of the person. A dead connection is noticed after 15 to 20 seconds. */
const common = ["-oBatchMode=yes", "-oConnectTimeout=5", "-oForwardAgent=no", "-oClearAllForwardings=yes", "-oServerAliveInterval=5", "-oServerAliveCountMax=3"];
/**
 * With the `ControlPath` of the person, a connection that they have open still carries this, for example when it needed a code to
 * sign in. Octave never makes one there, so it leaves nothing open.
 */
const separately = ["-oControlMaster=no", "-oControlPersist=no"];

/** A `ProxyCommand` can hang without an end. */
const openTime = 20_000;
const idleTime = 10 * 60_000;
/** After this, a server that did not share its connection is asked again. */
const separateTime = 60_000;
const settingsTime = 5000;
const lookEvery = 5000;
/** A timer that is this late slept with the computer. */
const sleepTime = 10_000;
const probeTime = 8000;

/** Another connection could not get there either. */
const isUnreachable = (error: string) => /timed out|refused|no route to host|unreachable|could not resolve|network is down|reset by|connection closed/i.test(error);

/**
 * Ends the connection as soon as nobody holds the input any more. So nothing of it outlives Octave, however that ends, and it needs
 * no session on the server for that.
 */
const keeper = `exec 3<&0
"$@" </dev/null 3<&- &
connection=$!
{ read -r _ <&3; kill $connection; } 2>/dev/null &
reader=$!
wait $connection
code=$?
kill $reader 2>/dev/null
exit $code`;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/** The name says whose it is, so two copies of Octave never touch each other's connections. */
const folderName = /^octave-ssh-(\d+)-/;
let folder: string | undefined;
let sockets = 0;

/** What a copy of Octave left that is gone. */
function sweep(place: string) {
  for (const name of readdirSync(place)) {
    const owner = Number(name.match(folderName)?.[1]);
    const path = join(place, name);
    try {
      if (!owner || isRunning(owner) || lstatSync(path).uid !== process.getuid?.()) continue;
      const left = readdirSync(path);
      if (!left.length) rmSync(path, { recursive: true });
      for (const socket of left) execFile(ssh, ["-F", "/dev/null", "-S", join(path, socket), "-O", "exit", "octave"], { timeout: 2000 }, () => rmSync(path, { recursive: true, force: true }));
    } catch {
      // Another copy was faster, or it belongs to somebody else.
    }
  }
}

function newSocket() {
  if (!folder || !existsSync(folder)) {
    // The path of a socket has at most 103 bytes, ssh adds 17 of its own for a moment, and gives some characters a meaning.
    const place = /^[\w./-]{1,55}$/.test(tmpdir()) ? tmpdir() : "/tmp";
    if (!folder) {
      sweep(place);
      process.once("exit", () => {
        for (const child of requests) child.kill();
        rmSync(folder!, { recursive: true, force: true });
      });
    }
    folder = mkdtempSync(join(place, `octave-ssh-${process.pid}-`));
  }
  return join(folder, String(++sockets));
}

/** What goes on at the moment, over any connection. */
const requests = new Set<ChildProcess>();

const addresses = () => Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter(({ internal, address }) => !internal && !address.startsWith("fe80:")).map(({ address }) => address);

/** The process that holds one open connection. */
class Master {
  readonly socket = newSocket();
  readonly #process: ChildProcess;
  readonly #addresses = addresses();
  readonly #onEnded: () => void;
  #error = "";
  #users = 0;
  #idle: NodeJS.Timeout | undefined;
  #isClosing = false;
  /** What the settings of the person said when it was opened. */
  settings: string | undefined;
  checkedAt = Date.now();
  hasEnded = false;
  hasServed = false;

  constructor(args: string[], host: string, onEnded: () => void) {
    this.#onEnded = onEnded;
    this.#process = spawn("/bin/sh", ["-c", keeper, "octave-ssh", ssh, ...args, ...common, "-M", "-S", this.socket, "-oControlPersist=no", "-N", "-T", host], { stdio: ["pipe", "ignore", "pipe"] });
    const end = () => {
      if (this.hasEnded) return;
      this.hasEnded = true;
      clearTimeout(this.#idle);
      this.#onEnded();
    };
    this.#process.once("error", end);
    this.#process.once("exit", end);
    this.#process.stdin!.on("error", () => {});
    this.#process.stderr!.setEncoding("utf8").on("data", (text: string) => { this.#error = (this.#error + text).slice(-4096); });
    // It must not keep a process alive that has nothing else to do.
    this.#process.unref();
    for (const stream of [this.#process.stdin, this.#process.stderr]) (stream as unknown as { unref(): void }).unref();
  }

  /** Resolves to what went wrong. */
  async opened() {
    for (const end = Date.now() + openTime; !existsSync(this.socket); await wait(10)) {
      if (this.hasEnded) {
        // The last words can come after the end.
        await wait(20);
        return this.#error || "SSH disconnected";
      }
      if (Date.now() > end) {
        this.close();
        return "Connection timed out";
      }
    }
    this.#rest();
    return undefined;
  }

  /** The system can remove old files from the folder for temporary ones. */
  get isUsable() {
    return !this.hasEnded && !this.#isClosing && existsSync(this.socket);
  }

  get isClosing() {
    return this.#isClosing;
  }

  /** This Mac is in another network. */
  get hasMoved() {
    const now = addresses();
    return this.#addresses.some((address) => !now.includes(address));
  }

  carry(child: ChildProcess) {
    clearTimeout(this.#idle);
    this.#users++;
    child.once("close", (code) => {
      this.#users--;
      if (code === 0) this.hasServed = true;
      this.#rest();
    });
  }

  #rest() {
    if (this.#users > 0 || this.hasEnded) return;
    if (this.#isClosing) return this.close();
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.close(), idleTime).unref();
  }

  /** Takes nothing new. What it carries can finish. */
  retire() {
    this.#isClosing = true;
    this.#rest();
  }

  close() {
    this.#isClosing = true;
    this.#process.stdin!.end();
  }
}

export interface SshRequest {
  timeout?: number | undefined;
  stdio?: StdioOptions | undefined;
  /** Goes over a connection of its own. Otherwise everything that comes after it would have to wait behind it. */
  isLarge?: boolean;
}

/** Everything that Octave does at one runner goes over one connection, as far as the server allows it. */
export class SharedConnection {
  static readonly #all = new Map<string, SharedConnection>();
  readonly #host: string;
  readonly #args: string[];
  #master: Master | undefined;
  #finding: Promise<Master | undefined> | undefined;
  #separateUntil = 0;
  #timer: NodeJS.Timeout | undefined;
  #lookedAt = 0;

  private constructor(host: string, config: string | undefined) {
    this.#host = host;
    this.#args = config ? ["-F", config] : [];
  }

  static to(host: string, config?: string) {
    const key = JSON.stringify([host, config]);
    let connection = this.#all.get(key);
    if (!connection) this.#all.set(key, connection = new SharedConnection(host, config));
    return connection;
  }

  /** Fails when the runner cannot be reached. The result is the process of one command there. */
  async start(command: string, { timeout, stdio, isLarge = false }: SshRequest = {}) {
    // Always waits, so that whoever called hears of a process that could not start.
    const master = await (isLarge ? undefined : (this.#finding ??= this.#find().finally(() => (this.#finding = undefined))));
    return this.#spawn(master, command, { timeout, stdio });
  }

  #spawn(master: Master | undefined, command: string, { timeout, stdio = "pipe" }: Omit<SshRequest, "isLarge">) {
    // Without a free session on the shared connection, or without that connection, ssh opens another one by itself.
    const child = spawn(ssh, [...this.#args, ...common, ...(master ? ["-oControlMaster=no", `-oControlPath=${master.socket}`] : separately), "-T", this.#host, command], { timeout, stdio });
    requests.add(child);
    child.once("close", () => requests.delete(child)).once("error", () => requests.delete(child));
    master?.carry(child);
    return child;
  }

  /** Undefined when each command needs its own connection. */
  async #find(): Promise<Master | undefined> {
    this.#look();
    const known = this.#master;
    if (known && Date.now() - known.checkedAt > settingsTime) {
      const settings = await this.#settings();
      known.checkedAt = Date.now();
      // Settings that cannot be read lead nowhere else.
      if (settings !== undefined && settings !== known.settings) known.retire();
    }
    if (this.#master?.isUsable) return this.#master;
    this.#master?.retire();
    this.#master = undefined;
    if (Date.now() < this.#separateUntil) return undefined;
    const master = new Master(this.#args, this.#host, () => this.#ended(master));
    const [problem, settings] = await Promise.all([master.opened(), this.#settings()]);
    if (problem !== undefined) {
      if (isUnreachable(problem)) throw new Error(problem);
      this.#separateUntil = Date.now() + separateTime;
      return undefined;
    }
    master.settings = settings;
    this.#master = master;
    this.#lookedAt = Date.now();
    this.#timer ??= setInterval(() => this.#look(), lookEvery).unref();
    return master;
  }

  #ended(master: Master) {
    // A server can let somebody in and still end a connection that is there to be shared.
    if (master === this.#master && !master.isClosing && !master.hasServed) this.#separateUntil = Date.now() + separateTime;
    if (master === this.#master) this.#master = undefined;
  }

  /** What ssh makes of the settings now, for example after an edit of the file. */
  #settings() {
    return new Promise<string | undefined>((resolve) => {
      execFile(ssh, [...this.#args, "-G", this.#host], { timeout: 5000 }, (error, output) => resolve(error ? undefined : output));
    });
  }

  /** After sleep or in another network, the connection can be dead without a sign of it. Nothing new may wait for that to show. */
  #look() {
    const hasSlept = Date.now() - this.#lookedAt > lookEvery + sleepTime;
    this.#lookedAt = Date.now();
    const master = this.#master;
    if (!master || !(hasSlept || master.hasMoved)) return;
    this.#master = undefined;
    const probe = this.#spawn(master, "true", { timeout: probeTime, stdio: "ignore" });
    probe.once("error", () => {}).once("close", (code) => code === 0 ? undefined : master.close());
    master.retire();
  }
}
