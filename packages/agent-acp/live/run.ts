import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { discover } from "../src/capabilities.ts";
import { backendIds, type BackendId, type SessionEvent } from "../src/events.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { providers } from "../src/providers.ts";
import { sanitize, tap, writeRecording, type Frame } from "../src/recording.ts";
import { Session } from "../src/session.ts";
import { forget, settle, startLive } from "./agents.ts";
import { note, scenarios } from "./scenarios.ts";

const small: Record<BackendId, { model: string; thinking?: string }> = { "claude-code": { model: "haiku" }, codex: { model: "gpt-6-luna", thinking: "low" } };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" }, thinking: { type: "string" }, purpose: { type: "string" },
    tokens: { type: "string", default: "120000" }, seconds: { type: "string", default: "60" }, save: { type: "boolean", default: false },
  },
});
const [backend, name] = positionals;
if (backend === "usage") {
  const ledger = new Ledger(sharedLedger);
  console.log(ledger.today());
  process.exit(0);
}
if (!backendIds.includes(backend as BackendId) || (name !== "options" && !scenarios[name ?? ""])) {
  console.error(`pnpm live <${backendIds.join(" | ")}> <options | ${Object.keys(scenarios).join(" | ")}> --purpose "why"\npnpm live usage\n\nEverything except options and usage uses your subscription.`);
  process.exit(1);
}
const backendId = backend as BackendId;
const provider = providers[backendId];
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-")));
writeFileSync(join(cwd, "note.txt"), note);
const start = () => startLive(backendId, cwd);

try {
  if (name === "options") {
    const adapter = start();
    const frames: Frame[] = [];
    const found = await discover(provider, { ...adapter, stream: tap(adapter.stream, frames) }, cwd);
    console.log(JSON.stringify(found, null, 2));
    if (values.save) save("options", frames, found.status === "available");
  }
  else await runLive(name!);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}

async function runLive(name: string) {
  if (!values.purpose) throw new Error("Say why with --purpose, so the shared list of live tests stays readable");
  const scenario = scenarios[name]!();
  const discussion = name === "discussion";
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  if (discussion) {
    git("init", "-q", "-b", "main");
    git("add", "note.txt");
    git("-c", "user.name=Octave", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Fixture");
  }
  const refs = discussion && git("show-ref", "--head");
  const prompts = Array.isArray(scenario.prompts) ? scenario.prompts : scenario.prompts[backendId];
  const ledger = new Ledger(sharedLedger);
  let providerSessionId: string | undefined;

  for (const [index, prompt] of prompts.entries()) {
    const attempt = await ledger.reserve(backendId, `${name}: ${values.purpose}`, Number(values.tokens));
    const adapter = start();
    const frames: Frame[] = [];
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);
    let tokens: number | null = null;
    let costUsd: number | null = null;
    let isStopped = false;
    const session: Session = new Session({
      provider,
      ...(discussion && { role: "discussion" }),
      adapter: { ...adapter, stream: tap(adapter.stream, frames) },
      cwd,
      prompt,
      submissionId: `live-${attempt}`,
      selection: { modelId: values.model ?? small[backendId].model, thinkingId: values.thinking ?? small[backendId].thinking ?? null },
      ...(providerSessionId !== undefined && { providerSessionId }),
      limits: { tokens: Number(values.tokens) },
      onEvent: (event) => {
        console.log(String(elapsed()).padStart(6), describe(event));
        if (event.type === "session") ({ providerSessionId } = event);
        if (event.type === "usage") {
          tokens = reportedTokens([event.usage]);
          ({ costUsd } = event.usage);
        }
        if (event.type === "permission") setTimeout(() => session.answer(event.key, scenario.decision ?? "deny"), 300);
        if (!isStopped && scenario.cancelWhen?.(event)) {
          isStopped = true;
          console.log(String(elapsed()).padStart(6), "-- cancel");
          session.cancel();
        }
        if (!isStopped && index === 0 && scenario.loseWhen?.(event)) {
          isStopped = true;
          console.log(String(elapsed()).padStart(6), "-- kill");
          process.kill(-adapter.pid!, "SIGKILL");
        }
      },
    });
    const deadline = setTimeout(() => session.cancel(), Number(values.seconds) * 1000);
    const end = await session.ended;
    clearTimeout(deadline);
    const elapsedMs = elapsed();
    await session.close();
    settle(ledger, attempt, { end: end.type === "failed" ? end.reason : end.type, elapsedMs, tokens, costUsd });
    console.log(String(elapsedMs).padStart(6), "END", JSON.stringify(end), JSON.stringify(session.stats), `stop ${elapsed() - elapsedMs} ms`);

    if (discussion) {
      assert.equal(git("show-ref", "--head"), refs);
      assert.equal(git("status", "--porcelain", "--untracked-files=all", "--ignored"), "");
      assert.equal(end.type, "completed");
      assert.ok(providerSessionId);
    }
    const bytes = frames.reduce((sum, { message }) => sum + JSON.stringify(message).length, 0);
    console.log(`       ${frames.length} messages, ${bytes} bytes`);
    if (values.save) save(`${name}${index === 0 ? "" : `-${index + 1}`}`, frames, end.type !== "disconnected");
  }
  if (providerSessionId !== undefined) await forget(backendId, cwd, providerSessionId);
  console.log("today", ledger.today());
  ledger.close();
}

function save(name: string, frames: Frame[], isComplete: boolean) {
  const answer = JSON.stringify(frames.find(({ message }) => "result" in message && JSON.stringify(message).includes("protocolVersion")));
  const folder = join(import.meta.dirname, "..", "recordings");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${backendId}-${name}.jsonl`);
  const manifest = { backendId, adapterVersion: /"version":"([^"]+)"/.exec(answer)?.[1] ?? "unknown", protocolVersion: 2, scenario: name.replace(/-2$/, ""), recordedOn: new Date().toISOString().slice(0, 10), isComplete };
  writeFileSync(file, writeRecording({ manifest, frames: sanitize(frames, cwd) }));
  console.log(`       saved ${file}`);
}

function describe(event: SessionEvent) {
  return event.type === "text" ? `text ${JSON.stringify(event.text)}` : JSON.stringify(event).slice(0, 600);
}
