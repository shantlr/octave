import { createServer, connect, type AddressInfo, type Socket } from "node:net";

/** A local proxy between an agent and its provider. Cutting it is an outage for that agent alone. It passes encrypted bytes on and reads none. */
export async function openCutProxy() {
  const sockets = new Set<Socket>();
  let isCut = false;
  let refused = 0;
  const server = createServer((client) => {
    client.on("error", () => {});
    if (isCut) {
      refused += 1;
      client.destroy();
      return;
    }
    client.once("data", (head) => {
      const [, host, port] = /^CONNECT ([^:\s]+):(\d+)/.exec(head.toString("latin1")) ?? [];
      if (!host) return client.destroy();
      const target = connect(Number(port), host, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        client.pipe(target).pipe(client);
      });
      for (const [one, other] of [[client, target], [target, client]] as const) {
        sockets.add(one);
        one.on("error", () => {});
        one.on("close", () => {
          sockets.delete(one);
          other.destroy();
        });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    env: { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url },
    get refused() { return refused; },
    get isCut() { return isCut; },
    cut() {
      isCut = true;
      for (const socket of sockets) socket.destroy();
    },
    restore() { isCut = false; },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
