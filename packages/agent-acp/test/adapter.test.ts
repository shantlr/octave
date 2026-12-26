import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adapterEnvironment, installedAdapter, startAdapter } from "../src/adapter.ts";
import { AcpConnector } from "../src/connector.ts";
import { Ledger, reportedTokens } from "../src/ledger.ts";
import { providers } from "../src/providers.ts";
import { recording, run, textOf } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-adapter-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Starts a child of its own, as real adapters do, and writes down both process IDs. */
const program = (script: string) => {
  const file = join(folder, "program.mjs");
  writeFileSync(file, `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(${JSON.stringify(join(folder, "pids"))}, [process.pid, child.pid].join());\n${script}`);
  return { command: process.execPath, args: [file] };
};
const pids = () => vi.waitFor(() => {
  const found = readFileSync(join(folder, "pids"), "utf8").split(",").map(Number);
  expect(found).toHaveLength(2);
  return found;
}, 5000);

test("both adapters are installed in the expected version", () => {
  for (const { packageName } of Object.values(providers)) expect(installedAdapter(packageName, import.meta.url).args[0]).toContain(packageName);
  expect(() => installedAdapter("@octave/nothing", import.meta.url)).toThrow("not installed");
});

test("keys and settings of the terminal stay out", () => {
  const env = adapterEnvironment({ PATH: "/bin", HOME: "/home", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "b", CODEX_API_KEY: "c", ANTHROPIC_BASE_URL: "d", CLAUDE_CODE_USE_BEDROCK: "1", NODE_OPTIONS: "e" }, { EXTRA: "1" });
  expect(env).toEqual({ PATH: "/bin", HOME: "/home", EXTRA: "1" });
});

test("stopping ends a program and everything it started, also when it crashed first", async () => {
  const polite = startAdapter(program(`process.stdin.resume().on("end", () => process.exit(0));`), folder);
  const first = await pids();
  await polite.stop();
  await vi.waitFor(() => expect(first.map(isAlive)).toEqual([false, false]));

  rmSync(join(folder, "pids"));
  const crashing = startAdapter(program(`setTimeout(() => process.exit(3), 100);`), folder);
  const second = await pids();
  expect(await crashing.exited).toBe("exited");
  await crashing.stop();
  await vi.waitFor(() => expect(second.map(isAlive)).toEqual([false, false]));
});

test("a program that ignores the end of its input is killed", async () => {
  const stubborn = startAdapter(program(`setInterval(() => {}, 1000);`), folder);
  const both = await pids();
  await stubborn.stop();
  await vi.waitFor(() => expect(both.map(isAlive)).toEqual([false, false]));
}, 10_000);

test.each([
  ["a missing program", { command: "/nowhere/adapter", args: [] }, "not-installed"],
  ["a program that ends at once", { command: process.execPath, args: ["-e", "0"] }, "start-failed"],
])("%s fails the run", async (_, command, code) => {
  const messages: unknown[] = [];
  const connector = new AcpConnector({ folder, start: (_provider, cwd) => startAdapter(command, cwd) });
  connector.connect(run(), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages).toEqual([{ type: "failed", code, isUnsent: true, sequence: 1 }]), 5000);
  await connector.closeAll();
});

test.each(["completed", "disconnected"])("a program that writes a lot and ends at once loses no text: %s", async (end) => {
  const { frames } = recording("claude-code-read");
  // The recorded answers by method, with the notifications in front of them.
  const methodOf = (id: unknown) => frames.find(({ from, message }) => from === "octave" && "id" in message && message.id === id)?.message as { method: string } | undefined;
  const start = frames.slice(0, frames.findIndex(({ message }) => "method" in message && message.method === "session/prompt"));
  const results = Object.fromEntries(start.flatMap(({ from, message }) => (from === "agent" && "result" in message ? [[methodOf(message.id)!.method, message.result]] : [])));
  const updates = [{ sessionUpdate: "state_update", state: "running" }, ...Array.from({ length: 3000 }, () => ({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "word " } })), ...(end === "completed" ? [{ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }] : [])];
  const file = join(folder, "burst.mjs");
  writeFileSync(file, `import { createInterface } from "node:readline"; import { writeSync } from "node:fs";
    const results = ${JSON.stringify(results)};
    const send = (message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n";
    createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method } = JSON.parse(line);
      let text = method === "auth/status" ? send({ method: "_auth/status_update", params: { authStatus: { kind: "account" } } }) : "";
      text += send({ id, result: results[method] ?? { messageId: "u" } });
      if (method === "session/prompt") for (const update of ${JSON.stringify(updates)}) text += send({ method: "session/update", params: { sessionId: "session-1", update } });
      for (let bytes = Buffer.from(text); bytes.length > 0; ) try { bytes = bytes.subarray(writeSync(1, bytes)); } catch (error) { if (error.code !== "EAGAIN") throw error; }
      if (method === "session/prompt") process.exit(0);
    });`);
  const messages: AgentMessage[] = [];
  const connector = new AcpConnector({ folder, start: (_provider, cwd) => startAdapter({ command: process.execPath, args: [file] }, cwd) });
  connector.connect(run({ selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null } }), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)?.type).toBe(end), 5000);
  expect(textOf(messages)).toBe("word ".repeat(3000));
  await connector.closeAll();
}, 10_000);

test("two launchers cannot take the last tokens", async () => {
  const path = join(folder, "ledger.db");
  new Ledger(path).close();
  const script = `import { Ledger } from ${JSON.stringify(join(import.meta.dirname, "../src/ledger.ts"))};
    const ledger = new Ledger(${JSON.stringify(path)}, { tokensPerDay: 100 });
    try { ledger.reserve("codex", "race", 100); console.log("reserved"); } catch { console.log("refused"); }`;
  const launch = () => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script]);
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.once("close", () => resolve(output.trim()));
  });
  expect((await Promise.all([launch(), launch()])).sort()).toEqual(["refused", "reserved"]);
});

test("the ledger counts unknown use as the most it could be, and a crash gives nothing back", () => {
  const ledger = new Ledger(join(folder, "ledger.db"), { tokensPerDay: 1000 });
  const first = ledger.reserve("codex", "a", 400);
  expect(() => ledger.reserve("codex", "b", 100)).toThrow("Another live test");
  ledger.finish(first, { end: "cancelled", elapsedMs: 1, tokens: null, costUsd: null });
  expect(ledger.today()).toEqual({ attempts: 1, tokens: 400, unreported: 1, assumedTokens: 400 });
  expect(() => ledger.reserve("codex", "c", 700)).toThrow("beyond the allowance");
  ledger.close();
});

test("two agents at once count as two, and start both or not at all", () => {
  const ledger = new Ledger(join(folder, "ledger.db"), { tokensPerDay: 1000 });
  expect(() => ledger.reserveTogether(["claude-code", "codex"], "a", 600)).toThrow("beyond the allowance");
  expect(ledger.today().attempts).toBe(0);
  const ids = ledger.reserveTogether(["claude-code", "codex"], "b", 200);
  expect(ledger.today()).toMatchObject({ attempts: 2, tokens: 400 });
  expect(() => ledger.reserve("codex", "c", 100)).toThrow("Another live test");
  for (const id of ids) ledger.finish(id, { end: "completed", elapsedMs: 1, tokens: 10, costUsd: null });
  expect(ledger.today()).toEqual({ attempts: 2, tokens: 20, unreported: 0, assumedTokens: 0 });
  ledger.close();
});

test("any number of small tests may run, until their tokens are used up", () => {
  const ledger = new Ledger(join(folder, "ledger.db"), { tokensPerDay: 1000 });
  for (let count = 0; count < 90; count += 1) ledger.finish(ledger.reserve("codex", "small", 100), { end: "completed", elapsedMs: 1, tokens: 10, costUsd: null });
  expect(ledger.today()).toEqual({ attempts: 90, tokens: 900, unreported: 0, assumedTokens: 0 });
  ledger.finish(ledger.reserve("codex", "last", 100), { end: "completed", elapsedMs: 1, tokens: 10, costUsd: null });
  expect(() => ledger.reserve("codex", "too much", 100)).toThrow("beyond the allowance");
  ledger.close();
});

test.each([null, 0, -5, Number.NaN])("a report of %s tokens is no report", (tokens) => {
  const ledger = new Ledger(join(folder, "ledger.db"), { tokensPerDay: 1000 });
  expect(ledger.finish(ledger.reserve("codex", "a", 300), { end: "completed", elapsedMs: 1, tokens, costUsd: null })).toEqual({ isReported: false });
  expect(ledger.today()).toMatchObject({ tokens: 300, unreported: 1 });
  ledger.close();
});

test("a sum that would be too low is not given", () => {
  const model = { modelId: "m", inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: null, totalTokens: 50 };
  const whole = { totalTokens: 50, inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd: null, models: [model], leftOut: null };
  expect(reportedTokens([whole, whole])).toBe(100);
  expect(reportedTokens([])).toBeNull();
  for (const partial of [null, undefined, { ...whole, totalTokens: null }, { ...whole, leftOut: "earlier-answers" as const }, { ...whole, models: [model, { ...model, totalTokens: null }] }]) expect(reportedTokens([whole, partial])).toBeNull();
});
