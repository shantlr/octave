import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { TerminalPort } from "@octave/contracts/terminal";
import { freePort } from "../../src/main/terminal/ports.ts";
import { readScripts } from "../../src/main/terminal/scripts.ts";
import { createFolder, createTerminals, createWorld, isAlive, placeOf } from "./support.ts";
import { until } from "./terminals-setup.ts";

const servers: Server[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

const portOf = (number: number, more: Partial<TerminalPort> = {}): TerminalPort => ({ number, passes: true, variable: "PORT", mode: "default", busy: "ask", ...more });
const serverCode = `require("http").createServer((q, s) => s.end("hello")).listen(Number(process.env.PORT || process.argv[1]), "127.0.0.1", () => console.log("LISTENING " + (process.env.PORT || process.argv[1])))`;
const serve = `'${process.execPath}' -e '${serverCode}'`;
const answers = (port: number) => fetch(`http://127.0.0.1:${port}`).then(() => true, () => false);
/** A program that Octave did not start, as in another terminal. */
async function startOutsider(port: number) {
  // With a shell in between that ends, so it is no child of this process.
  const child = spawn("/bin/sh", ["-c", `'${process.execPath}' -e '${serverCode}' ${port} >/dev/null 2>&1 & echo $!`], { env: { PATH: process.env["PATH"] }, stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (part) => (text += part));
  await until(() => text.includes("\n"));
  await expect.poll(() => answers(port), { timeout: 20_000 }).toBe(true);
  const pid = Number(text);
  children.push({ kill: () => isAlive(pid) && process.kill(pid, "SIGKILL") } as unknown as ChildProcess);
  return pid;
}

describe("saved commands", () => {
  test("belong to the repository, and values stay out of the list", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, folder, save } = createTerminals((place) => (place.repositoryId === "other" ? Promise.resolve({ status: "ready", title: "Other", repository: { name: "other", path: "/other" }, checkout: null }) : resolve(place)));
    const id = await save({ name: " Dev ", command: "pnpm dev", env: [{ name: "TOKEN", value: "secret-value" }] });
    expect(await terminals.listCommands(placeOf("one"))).toEqual([{ id, name: "Dev", command: "pnpm dev", port: null }]);
    expect(await terminals.listCommands(placeOf("own", "other"))).toEqual([]);
    expect(await terminals.getCommand(placeOf("one"), id)).toMatchObject({ env: [{ name: "TOKEN", value: "secret-value" }] });
    expect(statSync(join(folder, "terminal-commands.json")).mode & 0o777).toBe(0o600);
    const again = createTerminals(resolve, folder);
    expect(await again.terminals.listCommands(placeOf("own"))).toHaveLength(1);
    await again.terminals.deleteCommand(placeOf("own"), id);
    expect(await again.terminals.listCommands(placeOf("own"))).toEqual([]);
  });

  test("a file that cannot be read is kept aside", async () => {
    const { resolve } = await createWorld();
    const folder = createFolder();
    writeFileSync(join(folder, "terminal-commands.json"), "{ broken");
    const { terminals, save } = createTerminals(resolve, folder);
    expect(await terminals.listCommands(placeOf("own"))).toEqual([]);
    await save({});
    const aside = readdirSync(folder).find((name) => name.includes("unreadable"))!;
    expect(readFileSync(join(folder, aside), "utf8")).toBe("{ broken");
  });

  test("a command runs in its folder with its variables, passes or fails, and leaves the shell alone", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, open, show, save, run, tab, tabsOf } = createTerminals(resolve);
    const shell = await open("one");
    const passing = await save({ name: "Check", command: 'echo "$GREETING there"; pwd -P > where', env: [{ name: "GREETING", value: "good morning" }] });
    const failing = await save({ name: "Broken", command: "printf no-line; (exit 7)" });
    const [one, two] = [await run("one", passing), await run("one", failing)] as { status: "started"; tabId: string }[];
    await until(() => tab(one!.tabId)?.status === "passed" && tab(two!.tabId)?.status === "failed");
    expect(tab(two!.tabId)).toMatchObject({ code: 7, name: "Broken", isEnding: false });
    const [first, second] = [show(one!.tabId), show(two!.tabId)];
    await until(() => first.text().includes("Finished") && second.text().includes("Failed with code 7"));
    expect(first.text()).toContain("$ GREETING=… echo");
    expect(first.text()).toContain("good morning there");
    expect(first.text()).not.toContain("GREETING=good");
    expect(second.text()).toMatch(/no-line\r\n/);
    expect(readFileSync(join(bindings[0]!.path, "where"), "utf8").trim().normalize("NFC")).toBe(bindings[0]!.path.normalize("NFC"));
    shell.type("echo usable-$((1+1))\n");
    await until(() => shell.text().includes("usable-2"));
    // Once more, in the same place, with a new output.
    expect(await run("one", passing)).toEqual({ status: "started", tabId: one!.tabId });
    await until(() => tab(one!.tabId)?.status === "running");
    await until(() => tab(one!.tabId)?.status === "passed");
    expect(tabsOf("one").map(({ id }) => id)).toEqual([shell.tabId, one!.tabId, two!.tabId]);
    expect(await terminals.closeTab(one!.tabId, false)).toEqual({ status: "closed" });
    await until(() => !tab(one!.tabId));
  });

  test("one that runs is only shown, is stopped with all that it started, and a view follows its restart", async () => {
    const { resolve } = await createWorld();
    const { terminals, show, save, run, tab } = createTerminals(resolve);
    const id = await save({ name: "Watch", command: "sleep 300 & echo PID=$!; wait" });
    const { tabId } = (await run("own", id)) as { tabId: string };
    expect(await run("own", id)).toEqual({ status: "started", tabId });
    const view = show(tabId);
    await until(() => /PID=\d/.test(view.text()));
    const pid = Number(/PID=(\d+)/.exec(view.text())![1]);
    expect(await terminals.running()).toMatchObject([{ name: "Watch" }]);
    expect(await terminals.restart(tabId, null)).toEqual({ status: "started", tabId });
    expect(isAlive(pid)).toBe(false);
    await until(() => view.text().includes("Restarted") && /PID=\d/.test(view.text()));
    expect(view.text()).not.toContain(`PID=${pid}`);
    const next = Number(/PID=(\d+)/.exec(view.text())![1]);
    await terminals.stop(tabId);
    await until(() => tab(tabId)?.status === "stopped" && view.text().includes("Stopped"));
    expect(isAlive(next)).toBe(false);
  });

  test("one that is removed before it starts again stays away", async () => {
    const { resolve } = await createWorld();
    const { terminals, save, run, tab, tabsOf } = createTerminals(resolve);
    const id = await save({ name: "Check", command: "echo fine" });
    const { tabId } = (await run("own", id)) as { tabId: string };
    await until(() => tab(tabId)?.status === "passed");
    const again = run("own", id);
    await terminals.closeTab(tabId, true);
    expect(await again).toEqual({ status: "removed" });
    await until(() => tabsOf("own").length === 0);
    // A new start is not held back by it.
    expect(await run("own", id)).toMatchObject({ status: "started" });
  });

  test("one that ends before what it started counts as running until that has ended too", async () => {
    const { resolve } = await createWorld();
    const { terminals, show, save, run, tab } = createTerminals(resolve);
    const id = await save({ name: "Start", command: "nohup sleep 300 >/dev/null 2>&1 & echo PID=$!" });
    const { tabId } = (await run("own", id)) as { tabId: string };
    const view = show(tabId);
    await until(() => view.text().includes("still runs"));
    expect(tab(tabId)?.status).toBe("running");
    process.kill(Number(/PID=(\d+)/.exec(view.text())![1]));
    await until(() => tab(tabId)?.status === "passed");
    expect(await terminals.running()).toEqual([]);
  });
});

describe("ports", () => {
  test("a free port each time, so the same server runs twice, and a restart keeps it", async () => {
    const { resolve } = await createWorld("one", "two");
    const { terminals, save, run, tab } = createTerminals(resolve);
    const id = await save({ name: "Dev", command: serve, port: portOf(5173, { mode: "free" }) });
    const [one, two] = (await Promise.all([run("one", id), run("two", id)])) as { tabId: string }[];
    await until(() => tab(one!.tabId) && tab(two!.tabId));
    const ports = [tab(one!.tabId)!.port!, tab(two!.tabId)!.port!];
    expect(new Set(ports).size).toBe(2);
    for (const port of ports) await expect.poll(() => answers(port), { timeout: 20_000 }).toBe(true);
    await terminals.restart(one!.tabId, null);
    await until(() => tab(one!.tabId)!.status === "running" && !tab(one!.tabId)!.isEnding);
    expect(tab(one!.tabId)!.port).toBe(ports[0]);
    await expect.poll(() => answers(ports[0]!), { timeout: 20_000 }).toBe(true);
  });

  test("a port that another command uses asks, names it, and stops it only after the answer", async () => {
    const { resolve } = await createWorld("one", "two");
    const { save, run, show, tab } = createTerminals(resolve);
    const port = await freePort();
    const id = await save({ name: "Dev server", command: `${serve.replaceAll("process.env.PORT", "process.env.API_PORT")} `, port: portOf(port, { variable: "API_PORT" }) });
    const one = (await run("one", id)) as { tabId: string };
    // Also before it listens.
    const question = await run("two", id);
    expect(question).toEqual({ status: "port-in-use", port, problem: null, holder: { id: expect.any(String), name: "Dev server", place: "In “Discussion one” · shop", isOurs: true } });
    await expect.poll(() => answers(port), { timeout: 20_000 }).toBe(true);
    const later = await run("two", id);
    if (later.status !== "port-in-use") throw new Error("no question");
    const two = (await run("two", id, { type: "stop", holderId: later.holder.id })) as { status: string; tabId: string };
    expect(two.status).toBe("started");
    await until(() => tab(one.tabId)?.status === "stopped" && tab(two.tabId)?.status === "running");
    await expect.poll(() => answers(port), { timeout: 20_000 }).toBe(true);
    expect(tab(two.tabId)?.port).toBe(port);
    const view = show(two.tabId);
    await until(() => view.text().includes(`Stopped Dev server, which used port ${port}.`));
  });

  test("a program from outside is named, an old answer does not stop it, and a free port leaves it alone", async () => {
    const { resolve } = await createWorld();
    const { save, run, show, tab } = createTerminals(resolve);
    const port = await freePort();
    const pid = await startOutsider(port);
    const id = await save({ name: "Dev", command: serve, port: portOf(port) });
    const question = await run("own", id);
    expect(question).toMatchObject({ status: "port-in-use", holder: { name: "node", isOurs: false, place: `Not started by Octave · PID ${pid}` } });
    expect(await run("own", id, { type: "stop", holderId: "older" })).toMatchObject({ status: "port-in-use", problem: expect.stringContaining("Nothing was stopped") });
    expect(isAlive(pid)).toBe(true);
    const started = (await run("own", id, { type: "free" })) as { tabId: string };
    await until(() => tab(started.tabId)?.status === "running");
    expect(tab(started.tabId)!.port).not.toBe(port);
    const view = show(started.tabId);
    await until(() => view.text().includes(`Port ${port} is in use, so this one is free instead.`));
    expect(isAlive(pid)).toBe(true);
  });

  test("a program from outside is stopped on request, and one that can only be Octave is not", async () => {
    const { resolve } = await createWorld();
    const { save, run, tabsOf } = createTerminals(resolve);
    const port = await freePort();
    const pid = await startOutsider(port);
    const id = await save({ name: "Dev", command: serve, port: portOf(port) });
    const question = await run("own", id);
    if (question.status !== "port-in-use") throw new Error("no question");
    expect(await run("own", id, { type: "stop", holderId: question.holder.id })).toMatchObject({ status: "started" });
    expect(isAlive(pid)).toBe(false);

    const own = createServer();
    servers.push(own);
    const ownPort = await new Promise<number>((done) => own.listen(0, "127.0.0.1", () => done((own.address() as { port: number }).port)));
    const blocked = await save({ name: "Blocked", command: serve, port: portOf(ownPort) });
    const second = await run("own", blocked);
    expect(second).toMatchObject({ status: "port-in-use", holder: { place: "Part of Octave itself" } });
    if (second.status !== "port-in-use") throw new Error("no question");
    expect(await run("own", blocked, { type: "stop", holderId: second.holder.id })).toMatchObject({ status: "port-in-use", problem: expect.stringContaining("could not be stopped") });
    expect(tabsOf("own")).toHaveLength(1);
  });

  test("a server in a shell can give its port away, and the shell stays", async () => {
    const { resolve } = await createWorld();
    const { open, save, run, tab } = createTerminals(resolve);
    const port = await freePort();
    const shell = await open("own");
    shell.type(`PORT=${port} ${serve}\n`);
    await expect.poll(() => answers(port), { timeout: 20_000 }).toBe(true);
    await until(() => tab(shell.tabId)?.status === "running");
    const id = await save({ name: "Dev", command: serve, port: portOf(port) });
    const question = await run("own", id);
    expect(question).toMatchObject({ holder: { name: "node", place: "In “Discussion own” · shop", isOurs: true } });
    if (question.status !== "port-in-use") throw new Error("no question");
    expect(await run("own", id, { type: "stop", holderId: question.holder.id })).toMatchObject({ status: "started" });
    shell.type("echo here-$((1+1))\n");
    await until(() => shell.text().includes("here-2"));
  });

  test("without passing the port, nothing is checked and no variable is set", async () => {
    const { resolve } = await createWorld();
    const { save, run, show, tab } = createTerminals(resolve);
    const port = await freePort();
    await startOutsider(port);
    const id = await save({ name: "Fixed", command: `echo "<\${PORT:-unset}>"; ${serve} ${port}`, port: portOf(port, { passes: false }) });
    const { tabId } = (await run("own", id)) as { tabId: string };
    await until(() => tab(tabId)?.status === "failed");
    expect(tab(tabId)!.port).toBe(port);
    const view = show(tabId);
    await until(() => view.text().includes("EADDRINUSE"));
    expect(view.text()).toContain("<unset>");
  });
});

test("suggestions use the package manager of the repository", () => {
  const folder = createFolder();
  const write = (content: object) => writeFileSync(join(folder, "package.json"), JSON.stringify(content));
  expect(readScripts(folder)).toEqual({ file: null, scripts: [] });
  const scripts = { dev: "vite", deploy: "ship it" };
  write({ scripts });
  expect(readScripts(folder).scripts.map(({ command }) => command)).toEqual(["npm run dev", "npm run deploy"]);
  writeFileSync(join(folder, "pnpm-lock.yaml"), "");
  expect(readScripts(folder)).toEqual({ file: "package.json", scripts: [{ name: "dev", command: "pnpm dev", does: "vite" }, { name: "deploy", command: "pnpm run deploy", does: "ship it" }] });
  write({ scripts, packageManager: "yarn@4.1.0" });
  expect(readScripts(folder).scripts[0]!.command).toBe("yarn dev");
  writeFileSync(join(folder, "package.json"), "{ half");
  expect(readScripts(folder)).toEqual({ file: "package.json", scripts: [] });
  expect(existsSync(folder)).toBe(true);
});
