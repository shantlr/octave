import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { listeners, stillListening } from "../../../tests/support/processes.ts";

test.each(["127.0.0.1", "::1", "0.0.0.0"])("a port on %s counts as open until its server has closed", async (host) => {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const found = listeners([process.pid]).filter((address) => address.endsWith(`:${port}`));
  expect(found).toHaveLength(1);
  expect(await stillListening(found)).toEqual(found);
  server.close();
  await once(server, "close");
  expect(await stillListening(found)).toEqual([]);
});
