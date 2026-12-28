import { execFileSync } from "node:child_process";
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
async function check(backend: "codex" | "claude-code") {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-logo-")));
  try {
    const files = execFileSync(
      "git",
      ["ls-files", "AGENTS.md", "CLAUDE.md", ".agents/skills/octave-logo-motion", ".claude/skills/octave-logo-motion"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n");
    execFileSync("git", ["checkout-index", "--prefix=" + cwd + "/", ...files]);
    execFileSync("git", ["init", "-q"], { cwd });
    const skill = (dir: string) => join(cwd, dir, "skills/octave-logo-motion");
    for (const file of ["SKILL.md", "references/following-the-caret.html"]) {
      assert.equal(realpathSync(join(skill(".claude"), file)), realpathSync(join(skill(".agents"), file)));
    }
    const attempt = await ledger?.reserve(backend, "project logo skill discovery", limit);
    const started = Date.now();
    let id: string | undefined;
    let usage: RunUsage | undefined;
    let report = "";
    let end = "error";
    try {
      const adapter = ledger
        ? startLive(backend, cwd)
        : fakeAdapter({
            identity: "account",
            onPrompt: async ({ say }) => {
              await say("octave-logo-motion/SKILL.md following-the-caret.html longTask Overheating");
            },
          }).adapter;
      const session: Session = new Session({
        provider: writing(providers[backend], { path: cwd, gitFolders: [] }),
        adapter,
        cwd,
        submissionId: `check-${started}`,
        selection: {
          modelId: ledger ? (backend === "codex" ? "gpt-6-luna" : "haiku") : "small",
          thinkingId: ledger && backend === "codex" ? "low" : null,
        },
        prompt:
          "Read only. Find this project's sidebar character animation skill through project instructions or skills. Read its checks and open its linked HTML source via your project skill directory. In under 100 words report relative paths, the rule for the burst, one check, and the id and behavior of a long task control in the HTML. No edits.",
        limits: { tokens: limit },
        onEvent(event) {
          if (event.type === "session") id = event.providerSessionId;
          if (event.type === "permission") session.answer(event.key, "deny");
          if (event.type === "usage") usage = event.usage;
          if (event.type === "text") report += event.text;
          if (event.type === "usage") console.log(backend, event.usage.totalTokens);
        },
      });
      const deadline = setTimeout(() => session.cancel(), 60000);
      const outcome = await session.ended;
      clearTimeout(deadline);
      await session.close();
      end = outcome.type;
      assert.equal(end, "completed");
      console.log(backend, report);
      for (const detail of ["octave-logo-motion", "following-the-caret.html", "longTask", "Overheating"])
        assert.ok(report.includes(detail), detail);
    } finally {
      if (ledger && attempt !== undefined) {
        settle(ledger, attempt, { end, elapsedMs: Date.now() - started, tokens: reportedTokens([usage]), costUsd: usage?.costUsd ?? null });
        if (id) await forget(backend, cwd, id);
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

try {
  const results = await Promise.allSettled([check("codex"), check("claude-code")]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
} finally {
  ledger?.close();
}
