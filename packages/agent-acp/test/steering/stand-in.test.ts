import { once } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { connect, Server } from "node:net";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as lifetime from "../../../../tests/support/lifetime.ts";
import * as adapters from "../../src/adapter.ts";
import { trackedFolder } from "../../../../tools/run-folders.ts";
import { start } from "./stand-in.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function launch(name: string) {
  const fixture = await start("codex", {
    start: (program) => program.end(name),
    receive: () => {},
  });
  const close = () => fixture.close(async () => {});
  onTestFinished(close);
  return { path: join(fixture.folder, "agent.sock"), close };
}

async function identify(path: string) {
  const socket = connect(path);
  try {
    socket.write('{"argv":[],"cwd":"."}\n');
    const [reply] = await once(socket, "data");
    return reply.toString();
  } finally {
    socket.destroy();
  }
}

test.each(["a".repeat(110), "界".repeat(37)])("overlapping stand-ins have independent sockets (case %#)", async (prefix) => {
  const root = trackedFolder("/tmp", "steer-");
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const common = join(root, prefix);
  mkdirSync(common);
  vi.stubEnv("TMPDIR", common);
  const [left, right] = await Promise.all([launch("left"), launch("right")]);
  expect(left.path).not.toBe(right.path);
  for (const { path } of [left, right]) {
    expect(Buffer.byteLength(path)).toBeLessThan(104);
  }
  expect(await Promise.all([identify(left.path), identify(right.path)])).toEqual(["left", "right"]);
  await left.close();
  expect(existsSync(left.path)).toBe(false);
  expect(await identify(right.path)).toBe("right");
});

test("interrupted setup releases only its own listener and helper", async () => {
  const peer = await launch("peer");
  const folders = vi.spyOn(lifetime, "temporaryFolder");
  const listeners = vi.spyOn(Server.prototype, "listen");
  const failure = Error("interrupted after bind");
  vi.spyOn(adapters, "startAdapter").mockImplementationOnce(() => { throw failure; });
  await expect(launch("interrupted")).rejects.toBe(failure);

  async function expectReleased(index: number) {
    const { root, pid } = await folders.mock.results[index]!.value;
    expect(listeners.mock.contexts[index]).toMatchObject({ listening: false });
    expect(existsSync(root)).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
  await expectReleased(0);
  expect(await identify(peer.path)).toBe("peer");
  const fresh = await launch("fresh");
  expect(await identify(fresh.path)).toBe("fresh");
  await fresh.close();
  await expectReleased(1);
  expect(await identify(peer.path)).toBe("peer");
});
