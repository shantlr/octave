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
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { aRunner, thisMac, type Place } from "../../agent-runner/test/places.ts";
import { run as sampleRun } from "../test/support.ts";
import { forget, settle } from "./agents.ts";

const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const folder = mkdtempSync(join(tmpdir(),"octie-check-"));
const limit = 100000;
const marker = "GARDEN_READY";
async function play(place:Place, backend:string) {
  if (backend==="codex") {
    const agent = await place.agents.codex(text=>text.includes(marker));
    const turn = await agent.started(1);
    agent.records(turn);
    agent.says(turn.turnId,marker);
    agent.uses(turn.turnId,10);
    agent.completes(turn.turnId);
  } else {
    const agent = await place.agents.claude(text=>text.includes(marker));
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    agent.says(marker);
    agent.result([first],10);
    agent.idle();
  }
}

async function worker(backendId:"codex"|"claude-code",remote:boolean) {
  const purpose = remote ? "Octie runner" : "Octie local";
  const place = remote ? await aRunner({isLive:!!ledger}) : await thisMac(!!ledger);
  try {
    const selection = {backendId, modelId:backendId==="codex"?"gpt-6-luna":"haiku",thinkingId:backendId==="codex"?"low":null};
    let checked = 0;
    const run = sampleRun({selection,octie:true,connectionId:randomUUID(),runId:randomUUID(),submissionId:randomUUID(),
      session:{id:randomUUID(),providerSessionId:null},prompt:"Reply only "+marker+". Do not use any tools.",
      historyTools:[{name:"octie_allow_request",title:"Private",description:"",inputSchema:{type:"object"},onOffered(){},
        call(){checked++; return {text:"allow",isError:false};}}]});
    const attempt = await ledger?.reserve(backendId,purpose,limit);
    const started = Date.now();
    let end = "error";
    let followed:ReturnType<Place["start"]>|undefined;
    try {
      const rehearsal = ledger ? undefined : play(place,backendId);
      followed = place.start(run);
      const {said} = followed;
      while (!said.some(m=>["completed","failed","cancelled","paused","disconnected"].includes(m.type)) && Date.now()-started<120000) await wait(50);
      assert.equal(said.at(-1)?.type,"completed");
      await rehearsal;
      assert.equal(checked,1);
      const reply = said.flatMap(m=>m.type==="text"?[m.text]:[]).join("").trim();
      console.log(purpose,backendId,reply);
      assert.match(reply,/^GARDEN_READY\W*$/);
      end = "completed";
    } finally {
      const said = followed?.said ?? [];
      const usage = said.findLast(m=>m.type==="usage")?.["usage"] as RunUsage|undefined;
      const tokens = reportedTokens([usage]);
      console.log(purpose,backendId,end,tokens);
      if (ledger && attempt!==undefined) settle(ledger,attempt,{end,elapsedMs:Date.now()-started,tokens,costUsd:usage?.costUsd??null});
      followed?.connection.close();
      const session = said.find(m=>m.type==="session")?.["providerSessionId"];
      if (ledger && typeof session==="string") await forget(backendId,"project" in place && typeof place.project==="string"?place.project:folder,session);
    }
  } finally {await place.close();}
}

const live = new AcpConnector({ folder, source: "live", limits: { tokens: limit }, start: (provider,cwd) => startAgent(provider,import.meta.url,cwd) });
try {
  for (const backendId of ["claude-code","codex"] as const) {
    await worker(backendId,false);
    await worker(backendId,true);
    let source = "";
    for (const history of [true, false]) {
      const sample = new ScriptedAgent({ script: () => [], stepDelay: 1 });
      const response = history ? { notes: "Only garden notes. Include dates." } : { reply: "Ready", changes: { instructions: "Summarize garden notes with dates." } };
      sample.setNextDraft([{ type: "text", text: JSON.stringify(response) }, { type: "completed" }]);
      const selection = !ledger ? sampleSelection : { backendId, modelId: backendId === "codex" ? "gpt-6-luna" : "haiku", thinkingId: backendId === "codex" ? "low" : null };
      const attempt = await ledger?.reserve(backendId,history ? "Octie history" : "Octie template",limit);
      const started = Date.now();
      let usage: RunUsage | undefined;
      let end = "error";
      try {
        const text = history
          ? JSON.stringify({ historyPage: "user: Summarize only garden notes.\nassistant: Include recipes?\nuser: No, include dates instead.", kind: "source discussion" })
          : JSON.stringify({ source, request: "Use the source session alone. Keep each field under ten words." });
        const result = await draftOctie(ledger ? live : sample, { type: "octie.ask", text, selection }, m => {
          if (m.type === "usage") usage = m.usage;
        });
        end = "completed";
        console.log(backendId, result, reportedTokens([usage]));
        const data = JSON.parse(result.slice(result.indexOf("{"),result.lastIndexOf("}") + 1));
        if (history) {
          assert.match(data.notes,/garden/i);
          assert.match(data.notes,/date/i);
          source = data.notes;
          continue;
        }
        assert.match(JSON.stringify(data.changes),/garden/i);
        assert.match(JSON.stringify(data.changes),/date/i);
        assert.equal(typeof data.reply,"string");
      } finally {
        if (attempt !== undefined) settle(ledger!,attempt,{ end, elapsedMs: Date.now()-started, tokens: reportedTokens([usage]), costUsd: usage?.costUsd ?? null });
      }
    }
  }
} finally {
  await live.closeAll();
  ledger?.close();
  rmSync(folder,{ recursive:true, force:true });
}
