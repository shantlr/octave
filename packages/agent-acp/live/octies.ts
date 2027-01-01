import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { draftOctie, ScriptedAgent, sampleSelection } from "@octave/core";
import type { RunUsage } from "@octave/contracts";
import { AcpConnector } from "../src/connector.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { settle } from "./agents.ts";

const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const folder = mkdtempSync(join(tmpdir(),"octie-check-"));
const limit = 100000;
const live = new AcpConnector({ folder, source: "live", limits: { tokens: limit }, start: (provider,cwd) => startAgent(provider,import.meta.url,cwd) });
try {
  for (const backendId of ["claude-code","codex"] as const) {
    const sample = new ScriptedAgent({ script: () => [], stepDelay: 1 });
    sample.setNextDraft([{ type: "text", text: JSON.stringify({ reply: "Ready", changes: { instructions: "Summarize garden notes." } }) }, { type: "completed" }]);
    const selection = !ledger ? sampleSelection : { backendId, modelId: backendId === "codex" ? "gpt-6-luna" : "haiku", thinkingId: backendId === "codex" ? "low" : null };
    const attempt = await ledger?.reserve(backendId,"Octie template",limit);
    const started = Date.now();
    let usage: RunUsage | undefined;
    let end = "error";
    try {
      const text = JSON.stringify({ source: "Discussed garden notes and kitchen recipes.", request: "Summarize only garden notes. Keep each field under ten words." });
      const result = await draftOctie(ledger ? live : sample, { type: "octie.ask", text, selection }, m => {
        if (m.type === "usage") usage = m.usage;
      });
      end = "completed";
      console.log(backendId, result, reportedTokens([usage]));
      const data = JSON.parse(result.slice(result.indexOf("{"),result.lastIndexOf("}") + 1));
      assert.match(data.changes.instructions,/garden/i);
      assert.equal(typeof data.reply,"string");
    } finally {
      if (attempt !== undefined) settle(ledger!,attempt,{ end, elapsedMs: Date.now()-started, tokens: reportedTokens([usage]), costUsd: usage?.costUsd ?? null });
    }
  }
} finally {
  await live.closeAll();
  ledger?.close();
  rmSync(folder,{ recursive:true, force:true });
}
