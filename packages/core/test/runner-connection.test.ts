import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { slowNetwork } from "../../../tools/slow-network.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { SharedConnection } from "../src/runners/connection.ts";

type Network = Awaited<ReturnType<typeof slowNetwork>>;

/** The SSH server of this Mac, as the person who runs the tests, on a port of its own. */
const sshd = "/usr/sbin/sshd";
let folder: string;
let servers: ChildProcess[];
let networks: Network[];
let names = 0;

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

async function server(name: string, options = "") {
  const port = await freePort();
  const file = join(folder, `${name}-sshd`);
  writeFileSync(file, `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${folder}/host\nAuthorizedKeysFile ${folder}/key.pub\nPidFile none\nStrictModes no\nUsePAM no\n${options}\n`);
  const child = spawn(sshd, ["-D", "-e", "-f", file], { stdio: ["ignore", "ignore", "pipe"] });
  servers.push(child);
  for await (const line of child.stderr!) if (String(line).includes("listening")) break;
  writeFileSync(join(folder, `${name}-hosts`), `[127.0.0.1]:${port} ${readFileSync(join(folder, "host.pub"), "utf8")}`);
  const config = join(folder, `${name}-config`);
  writeFileSync(config, `Host fixture\n  HostName 127.0.0.1\n  Port ${port}\n  User ${userInfo().username}\n  IdentityFile "${folder}/key"\n  IdentitiesOnly yes\n  UserKnownHostsFile "${folder}/${name}-hosts"\n`);
  return config;
}

/** A network of its own for each test, so that nobody else counts there. */
async function network(config: string) {
  const one = await slowNetwork({ config, directory: folder }, `n${++names}`);
  networks.push(one);
  return one;
}

const result = async (child: ChildProcess, input = "") => {
  child.stdin?.end(input);
  const [output, [code]] = await Promise.all([text(child.stdout!), once(child, "close")]);
  return { output: output.trim(), code: code as number };
};
const say = async (connection: SharedConnection, what: string) => (await result(await connection.start(`echo ${what}`))).output;
/** Says that it has begun, and ends with its input. */
async function stream(connection: SharedConnection) {
  const child = await connection.start("sh -c 'echo ready; cat'");
  const closed = once(child, "close");
  await once(child.stdout!, "data");
  return { child, closed };
}

describe.skipIf(!existsSync(sshd))("the connection to a runner", () => {
  let config: string;

  beforeAll(async () => {
    // The settings of ssh and its server split a path with a space.
    folder = trackedFolder("/tmp", "octave-connection-");
    servers = [];
    networks = [];
    for (const name of ["host", "key", "other"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(folder, name)]);
    config = await server("usual");
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(() => {
    networks.forEach((one) => one.close());
    servers.forEach((one) => one.kill());
    rmSync(folder, { recursive: true, force: true });
  });

  test("everything goes over one connection, with its input, its output and its result", async () => {
    const net = await network(config);
    const connection = SharedConnection.to("fixture", net.config);
    const { child, closed } = await stream(connection);
    const answers = await Promise.all([1, 2, 3].map(async (code) => result(await connection.start(`sh -c 'cat; exit ${code}'`), `input ${code}`)));
    expect(answers).toEqual([1, 2, 3].map((code) => ({ output: `input ${code}`, code })));
    expect(SharedConnection.to("fixture", net.config)).toBe(connection);
    expect(net.count).toBe(1);
    // Something large must not hold up what is small.
    expect((await result(await connection.start("cat", { isLarge: true }), "large")).output).toBe("large");
    expect(net.count).toBe(2);
    child.stdin!.end();
    expect(await closed).toEqual([0, null]);
  });

  // Those that leave the clock alone, two at a time.
  test.concurrent("a silent connection is noticed in time, and a silent command is no lost connection", async () => {
    const [lost, quiet] = [await network(config), await network(config)];
    const [first, second] = await Promise.all([lost, quiet].map((net) => stream(SharedConnection.to("fixture", net.config))));
    let isQuietOpen = true;
    void second!.closed.then(() => (isQuietOpen = false));
    lost.silence();
    const since = performance.now();
    expect((await first!.closed)[0]).toBe(255);
    expect(performance.now() - since).toBeLessThan(30_000);
    expect(isQuietOpen).toBe(true);
    second!.child.stdin!.end();
    expect(await second!.closed).toEqual([0, null]);
    expect(quiet.count).toBe(1);
  });

  test.concurrent("what the server allows no room for on one connection gets another one", async () => {
    const net = await network(await server("limited", "MaxSessions 1"));
    const connection = SharedConnection.to("fixture", net.config);
    const streams = [await stream(connection), await stream(connection), await stream(connection)];
    expect(net.count).toBe(3);
    for (const { child, closed } of streams) {
      child.stdin!.end();
      expect(await closed).toEqual([0, null]);
    }
  });

  test.concurrent("a server that ends a connection without a command is asked with one each time", async () => {
    const net = await network(await server("impatient", "UnusedConnectionTimeout 1"));
    const connection = SharedConnection.to("fixture", net.config);
    for (const word of ["one", "two", "three"]) {
      expect(await say(connection, word)).toBe(word);
      await vi.waitFor(() => expect(net.open).toBe(0), 5000);
    }
  });

  test.concurrent("a lost connection ends what it carried, and the next command opens another one", async () => {
    const net = await network(config);
    const connection = SharedConnection.to("fixture", net.config);
    const { closed } = await stream(connection);
    net.cut();
    expect((await closed)[0]).toBe(255);
    expect(await say(connection, "back")).toBe("back");
    expect(net.count).toBe(2);
  });

  test("a runner that cannot be reached is asked once, and works as soon as it is back", async () => {
    const net = await network(config);
    const closed = await freePort();
    const file = join(folder, "away-config");
    const right = readFileSync(net.config, "utf8");
    writeFileSync(file, right.replace(/Port \d+/, `Port ${closed}`));
    const connection = SharedConnection.to("fixture", file);
    await expect(connection.start("true")).rejects.toThrow(/refused/);
    writeFileSync(file, right);
    expect(await say(connection, "back")).toBe("back");
  });

  test("after sleep, nothing waits for a connection that may be dead", async () => {
    const net = await network(config);
    const connection = SharedConnection.to("fixture", net.config);
    const { closed } = await stream(connection);
    net.silence();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const since = performance.now();
    expect(await say(connection, "awake")).toBe("awake");
    expect(performance.now() - since).toBeLessThan(5000);
    expect(net.count).toBe(2);
    expect((await closed)[0]).toBe(255);
    // Sooner than the connection itself would notice.
    expect(performance.now() - since).toBeLessThan(13_000);
  });

  test("after sleep, a connection that still works keeps what it carries", async () => {
    const net = await network(config);
    const connection = SharedConnection.to("fixture", net.config);
    const { child, closed } = await stream(connection);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    expect(await say(connection, "awake")).toBe("awake");
    child.stdin!.end();
    expect(await closed).toEqual([0, null]);
    // The first one had nothing else to do.
    await vi.waitFor(() => expect(net.open).toBe(1), 5000);
  });

  test("changed settings count for the next command, and leave a running one alone", async () => {
    const [before, after] = [await network(config), await network(config)];
    const file = join(folder, "changing-config");
    writeFileSync(file, readFileSync(before.config));
    const connection = SharedConnection.to("fixture", file);
    const { child, closed } = await stream(connection);
    writeFileSync(file, readFileSync(after.config));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6000 });
    expect(await say(connection, "changed")).toBe("changed");
    expect([before.count, after.count]).toEqual([1, 1]);
    child.stdin!.end();
    expect(await closed).toEqual([0, null]);
    await vi.waitFor(() => expect(before.open).toBe(0), 5000);
  });

  test("the shared connection of the person stays theirs, and still carries a runner that only it can reach", async () => {
    const net = await network(config);
    const own = join(folder, "own-socket");
    const file = join(folder, "own-config");
    const sharing = `  ControlMaster auto\n  ControlPersist 60\n  ControlPath ${own}\n`;
    writeFileSync(file, readFileSync(net.config, "utf8") + sharing);
    const connection = SharedConnection.to("fixture", file);
    const checkOwn = () => execFileSync("/usr/bin/ssh", ["-F", file, "-O", "check", "fixture"], { stdio: "pipe" });
    expect(await say(connection, "one")).toBe("one");
    expect((await result(await connection.start("cat", { isLarge: true }), "large")).output).toBe("large");
    expect(existsSync(own), "Octave opens nothing there").toBe(false);
    await once(spawn("/usr/bin/ssh", ["-F", file, "-oBatchMode=yes", "-fN", "fixture"], { stdio: "ignore" }), "exit");
    try {
      const count = net.count;
      expect(await say(connection, "two")).toBe("two");
      expect(net.count).toBe(count);
      // As with a code that only the person can enter.
      writeFileSync(file, readFileSync(net.config, "utf8").replace(`${folder}/key`, `${folder}/other`) + sharing);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6000 });
      expect(await say(connection, "three")).toBe("three");
      checkOwn();
    } finally {
      execFileSync("/usr/bin/ssh", ["-F", file, "-O", "exit", "fixture"], { stdio: "ignore" });
    }
  });

  test("a jump host and a ProxyCommand lead to the runner", async () => {
    const net = await network(config);
    const text = readFileSync(net.config, "utf8");
    const port = text.match(/Port (\d+)/)![1];
    const file = join(folder, "proxy-config");
    writeFileSync(file, `${text}${text.replace("Host fixture", "Host behind")}  ProxyJump fixture\n${text.replace("Host fixture", "Host piped")}  ProxyCommand /usr/bin/nc 127.0.0.1 ${port}\n`);
    for (const host of ["behind", "piped"]) {
      const connection = SharedConnection.to(host, file);
      expect(await say(connection, host)).toBe(host);
      const count = net.count;
      expect(await say(connection, "again")).toBe("again");
      expect(net.count).toBe(count);
    }
  });

  describe("of another Octave", () => {
    let places: string;
    beforeEach(() => {
      places = trackedFolder("/tmp", "octave-places-");
    });
    afterEach(() => {
      rmSync(places, { recursive: true, force: true });
    });
    /** Runs one command, says so, and then does what `end` says. */
    async function octave(net: Network, end: string) {
      const script = `import { SharedConnection } from ${JSON.stringify(join(import.meta.dirname, "../src/runners/connection.ts"))};
        const connection = SharedConnection.to("fixture", ${JSON.stringify(net.config)});
        const child = await connection.start("sh -c 'echo ready; cat'");
        child.stdout.once("data", () => { console.log("ready"); ${end} });`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TMPDIR: places }, stdio: ["ignore", "pipe", "inherit"] });
      await once(child.stdout, "data");
      return child;
    }
    const left = () => readdirSync(places).filter((name) => name.startsWith("octave-ssh-"));

    test("nothing stays open after it quits or crashes, and the next one cleans up", async () => {
      const net = await network(config);
      const quits = await octave(net, "process.exit(0);");
      if (quits.exitCode === null) await once(quits, "exit");
      await vi.waitFor(() => expect(net.open).toBe(0), 5000);
      expect(left()).toEqual([]);
      const crashes = await octave(net, "");
      expect(net.open).toBe(1);
      const gone = once(crashes, "exit");
      crashes.kill("SIGKILL");
      await gone;
      await vi.waitFor(() => expect(net.open).toBe(0), 5000);
      expect(left()).toHaveLength(1);
      // A folder with a socket that nobody answers, and one of a copy that still runs.
      writeFileSync(join(places, left()[0]!, "1"), "");
      mkdirSync(join(places, `octave-ssh-${process.pid}-running`));
      const next = await octave(net, "");
      await vi.waitFor(() => expect(left().map((name) => Number(name.split("-")[2])).toSorted()).toEqual([next.pid, process.pid].toSorted()), 5000);
      next.kill("SIGKILL");
    });

    test("two copies have their own connections", async () => {
      const net = await network(config);
      const connection = SharedConnection.to("fixture", net.config);
      const { child, closed } = await stream(connection);
      const other = await octave(net, "");
      expect(net.count).toBe(2);
      other.kill("SIGKILL");
      await vi.waitFor(() => expect(net.open).toBe(1), 5000);
      expect(await say(connection, "still here")).toBe("still here");
      expect(net.count).toBe(2);
      child.stdin!.end();
      expect(await closed).toEqual([0, null]);
    });
  });
});
