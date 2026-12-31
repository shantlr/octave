import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";

/** A network between this Mac and an SSH server that a check can slow down, watch and break. */
export async function slowNetwork({ config, directory }: { config: string; directory: string }, name = "network") {
  const text = readFileSync(config, "utf8");
  const port = Number(text.match(/Port (\d+)/)![1]);
  const hosts = text.match(/UserKnownHostsFile "([^"]+)"/)![1]!;
  let isDead = false;
  const open = new Set<{ sockets: [Socket, Socket]; isSilent: boolean }>();
  const network = {
    /** How long a message takes in both directions together, in milliseconds. */
    roundTrip: 0,
    /** Connections from the beginning. */
    count: 0,
    /** The configuration that leads through this network. */
    config: join(directory, `${name}-config`),
    get open() {
      return open.size;
    },
    /** Nothing gets through any more over the connections that there are, and neither end hears of it. New ones work. */
    silence() {
      for (const one of open) one.isSilent = true;
    },
    /** Nothing answers at all. */
    set isDead(value: boolean) {
      isDead = value;
      if (value) network.silence();
    },
    cut() {
      for (const { sockets } of open) sockets.forEach((socket) => socket.destroy());
    },
    close() {
      network.cut();
      server.close();
    },
  };
  const server = createServer((near) => {
    network.count++;
    const far = connect(port, "127.0.0.1");
    const one = { sockets: [near, far] as [Socket, Socket], isSilent: isDead };
    open.add(one);
    for (const [from, to] of [[near, far], [far, near]] as const) {
      from.setNoDelay(true);
      const later = (work: () => void) => setTimeout(() => one.isSilent || work(), network.roundTrip / 2);
      from.on("data", (bytes) => void later(() => to.writable && to.write(bytes)));
      from.on("end", () => void later(() => to.end()));
      from.on("error", () => {});
      from.on("close", () => {
        open.delete(one);
        later(() => to.destroy());
      });
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const slowPort = (server.address() as AddressInfo).port;
  writeFileSync(`${hosts}-${name}`, readFileSync(hosts, "utf8").replaceAll(`]:${port} `, `]:${slowPort} `));
  writeFileSync(network.config, text.replace(`Port ${port}`, `Port ${slowPort}`).replace(hosts, `${hosts}-${name}`));
  return network;
}
