import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RunUsage } from "@octave/contracts";
import type { AgentConnection } from "@octave/core";
import { AcpConnector } from "../src/connector.ts";
import type { BackendId } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { fakeAdapter } from "../test/support.ts";
import { forget, settle } from "./agents.ts";

/**
 * Which temporary folder the commands of both agents have. Each place gets one message. Only a command without a sandbox, or in that of
 * Codex, has the folder of the system. Claude Code gives its sandbox a folder of its own, and Octave gives one to Codex in a discussion.
 */
const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 120_000;
const places = ["discussion", "standard", "auto"] as const;

async function check(backendId: BackendId, place: (typeof places)[number]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-temporary-")));
  const workspace = join(root, "workspace");
  const repository = join(root, "shop");
  const file = join(workspace, "temporary.txt");
  const expected = place === "auto" || (backendId === "codex" && place === "standard") ? process.env["TMPDIR"]! : undefined;
  let cwd = "";
  let sessionId: string | undefined;
  const connector = new AcpConnector({
    folder: join(root, "sessions"), limits: { tokens: limit }, ...(ledger && { source: "live" as const }),
    start: (provider, folder) => {
      cwd = folder;
      return ledger ? startAgent(provider, import.meta.url, folder) : fakeAdapter({ identity: "account", onPrompt: ({ say }) => {
        writeFileSync(file, `${expected ?? "its own"}\n`);
        say("Done");
      } }).adapter;
    },
  });
  let connection: AgentConnection | undefined;
  let usage: RunUsage | undefined;
  let end = "error";
  try {
    for (const path of [repository, join(workspace, ".tmp")]) mkdirSync(path, { recursive: true });
    for (const path of [repository, workspace]) execFileSync("git", ["init", "-q", path]);
    const attempt = await ledger?.reserve(backendId, `Temporary folder in ${place}`, limit);
    const startedAt = Date.now();
    const done = Promise.withResolvers<void>();
    try {
      connection = connector.connect({
        selection: !ledger ? { backendId, modelId: "small", thinkingId: null } : backendId === "codex" ? { backendId, modelId: "gpt-6-luna", thinkingId: "low" } : { backendId, modelId: "haiku", thinkingId: null },
        ...(place === "discussion" ? { researchRoots: [repository], homeRootCount: 1, brainstormFolder: workspace } : { workspace: { path: workspace, gitFolders: [], autoPermissions: place === "auto" } }),
        session: { id: "test", providerSessionId: null }, origin: "user", handoff: null, runId: place, submissionId: place, discussionId: "test",
        prompt: "Run exactly this shell command once: printenv TMPDIR > temporary.txt\nDo nothing else. Then reply only \"Done\".",
      }, (message) => {
        if (message.type === "session") sessionId = message.providerSessionId;
        if (message.type === "usage") usage = message.usage;
        // Claude Code asks about every command in Standard. This one only writes in its own workspace.
        if (message.type === "permission") connection?.answer(message.requestId, message.title.includes("printenv TMPDIR") ? "allow" : "deny");
        if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
          end = message.type === "failed" ? message.code : message.type;
          done.resolve();
        }
      });
      const timer = setTimeout(() => connection?.cancel(), 120_000);
      await done.promise;
      clearTimeout(timer);
    } finally {
      connection?.close();
      await connection?.ended;
      const tokens = reportedTokens([usage]);
      if (ledger && attempt !== undefined) settle(ledger, attempt, { end, elapsedMs: Date.now() - startedAt, tokens, costUsd: usage?.costUsd ?? null });
      console.log(`${backendId} ${place}: ${end}, ${tokens ?? "unknown"} tokens, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    }
    assert.equal(end, "completed");
    const found = readFileSync(file, "utf8").trim();
    console.log(`       ${found.replace(root, "<root>")}`);
    if (expected !== undefined) assert.equal(found, expected);
    else assert.ok(found !== "");
    console.log(`ok     ${backendId} ${place}`);
  } finally {
    await connector.closeAll();
    if (ledger && sessionId) await forget(backendId, cwd, sessionId);
    rmSync(root, { recursive: true, force: true });
  }
}

const results = await Promise.allSettled((["claude-code", "codex"] as const).map(async (backendId) => {
  for (const place of places) await check(backendId, place);
}));
for (const result of results) {
  if (result.status === "fulfilled") continue;
  console.error(result.reason);
  process.exitCode = 1;
}
ledger?.close();
