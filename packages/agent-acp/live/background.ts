import { strict as assert } from "node:assert";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RunUsage } from "@octave/contracts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { providers, writing } from "../src/providers.ts";
import { Session } from "../src/session.ts";
import { fakeAdapter } from "../test/support.ts";
import { forget, settle, startLive } from "./agents.ts";

const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 100_000;
const backend = "claude-code";

async function check(expected: "PASS" | "FAIL") {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-check-")));
  const command = `sleep 8 && test 1 = ${expected === "PASS" ? 1 : 2}`;
  const attempt = await ledger?.reserve(backend, `background ${expected}`, limit);
  const started = Date.now();
  let id: string | undefined;
  let usage: RunUsage | undefined;
  let running = false;
  let exited = false;
  let report = "";
  let end = "error";
  try {
    const adapter = ledger ? startLive(backend, cwd) : fakeAdapter({
      identity: "account",
      onPrompt: async ({ update, end, say }) => {
        await update({ sessionUpdate: "terminal_update", terminalId: "test", command });
        await end("end_turn", { background: [{ type: "terminal", terminalId: "test" }] });
        await update({ sessionUpdate: "terminal_update", terminalId: "test", exitStatus: {} });
        await update({ sessionUpdate: "state_update", state: "idle", background: [] });
        await update({ sessionUpdate: "state_update", state: "running" });
        await say(expected);
      },
    }).adapter;
    const session: Session = new Session({
      provider: writing(providers[backend], { path: cwd, gitFolders: [] }),
      adapter, cwd, submissionId: `check-${started}`,
      selection: { modelId: ledger ? "haiku" : "small", thinkingId: null },
      prompt: `Use Bash with run_in_background=true to run exactly: ${command}\nReply STARTED immediately and end your turn. When notified of completion, reply PASS or FAIL based on exit status. No other tools.`,
      limits: { tokens: limit },
      onEvent(event) {
        if (event.type === "session") id = event.providerSessionId;
        if (event.type === "permission") session.answer(event.key, event.title === command ? "allow" : "deny");
        if (event.type === "usage") usage = event.usage;
        if (event.type === "activity" && event.check) {
          running ||= !event.check.ended;
          exited ||= !!event.check.ended;
        }
        if (event.type === "text" && exited) report += event.text;
        if (event.type === "text" || event.type === "usage" || event.type === "ended") console.log(event);
      },
    });
    const deadline = setTimeout(() => session.cancel(), 60000);
    const outcome = await session.ended;
    clearTimeout(deadline);
    await session.close();
    end = outcome.type;
    assert.equal(end, "completed");
    assert.ok(running && exited);
    assert.ok(report.includes(expected));
  } finally {
    if (ledger && attempt !== undefined) {
      settle(ledger, attempt, { end, elapsedMs: Date.now() - started, tokens: reportedTokens([usage]), costUsd: usage?.costUsd ?? null });
      if (id) await forget(backend, cwd, id);
    }
    rmSync(cwd, { recursive: true, force: true });
  }
}

try {
  await check("PASS");
  await check("FAIL");
} finally {
  ledger?.close();
}
