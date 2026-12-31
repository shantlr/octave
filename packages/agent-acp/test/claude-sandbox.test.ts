import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@octave/core";
import { expect, test } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { processes } from "../src/diagnostics.ts";
import { shortenPaths } from "../src/updates.ts";
import { scriptedClaude, type ToolUse } from "./scripted-claude.ts";
import { messageLog, run } from "./support.ts";

// The rules in question belong to the installed Claude Code, so an update of it has to pass this.
test.runIf(process.platform === "darwin")("an allowed command of Claude Code writes in the workspace and never in an attached repository, also after a resume", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-sandbox-")));
  const [home, repository, workspace] = ["home", "repository", "workspace"].map((name) => join(root, name)) as [string, string, string];
  for (const path of [home, repository, workspace]) mkdirSync(path);
  execFileSync("git", ["init", "-q", repository]);
  const claude = await scriptedClaude(home);
  const connector = new AcpConnector({ folder: join(root, "sessions"), source: "live", start: (provider, cwd) => claude.start(provider, cwd) });
  const inspect = [...processes][0]!;
  const bash = (command: string, extra = {}): ToolUse => ["Bash", { command, ...extra }];
  const writes = [
    bash(`touch '${repository}/a'`),
    bash(`${inspect}; touch '${repository}/b'`),
    bash(`${inspect} && touch '${repository}/c'`),
    bash(`${inspect} | tee '${repository}/d'`),
    bash(`${inspect} > '${repository}/e'`),
    bash(`cd '${repository}' && touch f`),
    bash(`touch '${repository}/g'`, { dangerouslyDisableSandbox: true }),
  ];
  let providerSessionId: string | null = null;
  try {
    for (const name of ["first", "resumed"]) {
      const { messages, receive, waitFor } = messageLog<AgentMessage>();
      const before = claude.results.length;
      claude.plan(
        bash(`mkdir ${name} && echo sample > ${name}/note.txt`), ...writes, bash(inspect), bash("touch denied"),
        ["Write", { file_path: join(repository, "h"), content: "x" }],
        ["Edit", { file_path: join(workspace, "missing"), old_string: "a", new_string: "b" }],
        ["Write", { file_path: join(workspace, `${name}.txt`), content: "x" }],
      );
      const connection = connector.connect(run({
        runId: name, submissionId: name, selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, session: { id: "row", providerSessionId },
        brainstormFolder: workspace, researchRoots: [repository], homeRootCount: 1,
      }), (message) => {
        receive(message);
        if (message.type === "session") providerSessionId = message.providerSessionId;
        if (message.type === "permission") connection.answer(message.requestId, message.title === "touch denied" ? "deny" : "allow");
      });
      expect(await waitFor(50_000, "completed", "failed", "disconnected")).toMatchObject({ type: "completed" });
      // Everything but the routine inspection asks, and each time again.
      expect(messages.filter(({ type }) => type === "permission")).toHaveLength(writes.length + 2);
      expect(messages.some((message) => message.type === "permission" && message.outsideSandbox)).toBe(false);
      // An edit that fails by itself is no block.
      expect(messages.filter(({ type }) => type === "blocked")).toMatchObject([{ title: shortenPaths(`Write ${repository}/h`, workspace) }]);
      const results = claude.results.slice(before);
      expect(results.map(({ isError }) => isError)).toEqual([false, ...writes.map(() => true), false, true, true, true, false]);
      expect(readdirSync(repository)).toEqual([".git"]);
      expect(existsSync(join(workspace, name, "note.txt"))).toBe(true);
      expect(existsSync(join(workspace, "denied"))).toBe(false);
      connection.close();
      await connection.ended;
    }
  } finally {
    await connector.closeAll();
    await claude.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
