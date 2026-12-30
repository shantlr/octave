import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { SshCommands } from "../../core/src/runners/ssh.ts";
import { Ledger, sharedLedger } from "../src/ledger.ts";

// Run inside the recorder's disposable host, while the verified login still exists.
export async function checkVpsReply(client: SshCommands, agent: "claude" | "codex", rehearsal: boolean, signal: AbortSignal) {
  const folder = mkdtempSync(join(tmpdir(), "octave-vps-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
  const session = "sample";
  try {
    git("init", "-q");
    git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "--allow-empty", "-qm", "root");
    await client.checkout("demo", session, folder, git("rev-parse", "HEAD"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const ledger = rehearsal ? undefined : new Ledger(sharedLedger);
  const id = "smoke";
  let tokens: number | null = null;
  let end = "failed";
  try {
    const attempt = await ledger?.reserve(agent === "claude" ? "claude-code" : agent, "Docker SSH reply", 100_000);
    const started = Date.now();
    try {
      signal.throwIfAborted();
      const model = agent === "claude" ? "haiku" : "gpt-6-luna";
      let result = await client.startAgent({ id, session, agent, model, effort: agent === "codex" ? "low" : null,
        prompt: "Reply with exactly OCTAVE_OK. Do not use any tools." });
      while (result.state === "running") {
        await wait(500, undefined, { signal });
        if (Date.now() - started > 120_000) throw Error("Reply timed out");
        const status = await client.status(id);
        assert.ok(status);
        result = status;
      }
      tokens = result.tokens ?? null;
      assert.equal(result.state, "completed");
      assert.ok(result.events.map(event => event.text).join("").trim() === "OCTAVE_OK");
      if (rehearsal) assert.equal(tokens, 12);
      end = "completed";
      console.log(agent + " replied OCTAVE_OK. Tokens used: " + (tokens ?? "unknown (full reservation counted)"));
    } finally {
      if (attempt !== undefined) ledger!.finish(attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: null });
    }
  } finally {
    ledger?.close();
  }
}
