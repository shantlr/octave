import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";

export type Cleanup = () => unknown;

export async function release(steps: Cleanup[], errors: unknown[] = []) {
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, errors.map(String).join("\n"), { cause: errors[0] });
}

export async function stopChild(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) });
  child.kill("SIGKILL");
  await exited;
}

/** The worker owns the listening end. Even SIGKILL closes every connection.
 * A late client must see this run's greeting, even if another run reused the port.
 * No PID collection, process scans or on-disk socket to recover. */
export async function lifetime() {
  const token = randomUUID();
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {}).once("close", () => sockets.delete(socket));
    socket.write(token + "\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  // Also usable in ES modules and in a quoted shell command.
  const node = `const owner=process.getBuiltinModule("net").connect(${port},"127.0.0.1");const expired=()=>process.exit(1);const deadline=setTimeout(expired,5000);let greeting="";owner.on("error",expired).on("close",expired).on("data",b=>{greeting+=b;if(greeting==="${token}\\n")clearTimeout(deadline);else if(greeting.includes("\\n"))expired()});`;
  const perl = `use IO::Socket::INET; alarm 5; my $owner=IO::Socket::INET->new(PeerAddr=>"127.0.0.1:${port}") or die; die unless <$owner> eq "${token}\\n"; alarm 0;`;
  let closing: Promise<void> | undefined;
  async function close() {
    const closed = once(server, "close", { signal: AbortSignal.timeout(5000) });
    server.close();
    for (const socket of sockets) socket.end();
    await closed;
  }
  return {
    node, perl, port,
    close: () => closing ??= close(),
  };
}

export type Lifetime = Awaited<ReturnType<typeof lifetime>>;

/** A stopped process cannot handle EOF. Its own child waits for either
 * parent death (pipe EOF) or worker death. Reparenting invalidates ownership
 * even if the original PID has already been reused. */
export function stoppedSleep(owner: Lifetime) {
  return `perl -MPOSIX -MIO::Select -e '${owner.perl}
    pipe(my $read,my $write) or die;
    pipe(my $ready,my $starting) or die;
    my $parent=$$;
    my $child=fork; die unless defined $child;
    unless ($child) {
      close $write; close $starting;
      POSIX::setsid();
      scalar <$ready>;
      exit unless getppid()==$parent;
      kill "STOP",$parent or die;
      $SIG{PIPE}="IGNORE"; $|=1; print "PAUSED=$parent WATCHER=$$\\n";
      IO::Select->new($read,$owner)->can_read(120);
      kill 9,$parent if getppid()==$parent;
      exit;
    }
    use Fcntl; fcntl($write,F_SETFD,0) or die;
    exec "sleep","120";
  ' &`.replaceAll("\n", " ");
}

/** A single IPC peer survives abrupt worker exit just long enough to check
 * the disposable directory. A failed normal teardown keeps recovery records. */
export async function temporaryFolder(kind: "local" | "sockets" | "docker" = "local") {
  const label = kind === "docker" ? `octave.fixture=${randomUUID()}` : undefined;
  const helper = fork(new URL("./disposable-folder.ts", import.meta.url), [kind, ...(label ? [label] : [])], { detached: true, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const [root] = await once(helper, "message", { signal: AbortSignal.timeout(5000) }).catch((error: unknown) => {
    if (helper.connected) helper.disconnect();
    throw error;
  });
  // A missed hook must not itself keep a worker alive.
  helper.unref();
  helper.channel?.unref();
  let finished: Promise<void> | undefined;
  async function finish(steps: Cleanup[]) {
    helper.ref();
    helper.channel?.ref();
    const errors: unknown[] = [];
    try {
      await release(steps);
    } catch (error) {
      errors.push(error);
    }
    await release([async () => {
      if (!helper.connected) throw Error(`Lost fixture helper for ${root}`);
      const exited = once(helper, "exit", { signal: AbortSignal.timeout(10000) });
      helper.send(errors.length ? "retain" : "remove");
      if ((await exited)[0] !== 0) throw Error(`Could not remove ${root}`);
    }], errors);
  }
  return {
    root: root as string,
    label,
    pid: helper.pid!,
    finish: (steps: Cleanup[]) => finished ??= finish(steps),
  };
}
