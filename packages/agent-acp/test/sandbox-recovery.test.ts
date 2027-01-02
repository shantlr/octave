import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConnection, AgentMessage } from "@octave/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import type { Denial } from "../src/sandbox-denials.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { scriptedClaude, type ToolUse } from "./scripted-claude.ts";
import { scriptedCodex, type CommandUse } from "./scripted-codex.ts";
import { messageLog, run } from "./support.ts";

// Real agents and sandboxes, scripted models. macOS can omit recent denials from log show.
const places = (["codex", "claude-code"] as const).flatMap((backendId) => (["brainstorm", "implementation"] as const).map((kind) => ({ backendId, kind })));

const look = "/bin/ps -p 1 -o pid,ucomm";

describe.runIf(process.platform === "darwin").each(places)("$backendId in $kind", ({ backendId, kind }) => {
  let root: string;
  let workspace: string;
  let outside: string;
  let denials: Denial[];
  let agent: { heard: string[]; close: () => Promise<unknown> };
  let plan: (...uses: [command: string, leaves?: "outside"][]) => void;
  let connector: AcpConnector;
  let providerSessionId: string | null;

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "octave-recovery-")));
    workspace = join(root, "workspace");
    // Codex may write everywhere in the temporary folder, and Claude Code only in its workspace.
    outside = trackedFolder(join(import.meta.dirname, "../../../node_modules"), ".recovery-");
    for (const path of [join(root, "home"), workspace]) mkdirSync(path);
    execFileSync("git", ["init", "-q", workspace]);
    providerSessionId = null;
    let start: ConstructorParameters<typeof AcpConnector>[0]["start"];
    if (backendId === "codex") {
      const codex = await scriptedCodex(join(root, "home"));
      agent = codex;
      start = codex.start;
      plan = (...uses) => codex.plan(...uses.map(([command, leaves]): CommandUse => [command, leaves ? { sandbox_permissions: "require_escalated", justification: "The work needs it." } : {}]));
    } else {
      const claude = await scriptedClaude(join(root, "home"));
      agent = claude;
      start = (provider, cwd) => claude.start(provider, cwd);
      plan = (...uses) => claude.plan(...uses.map(([command, leaves]): ToolUse => ["Bash", { command, ...(leaves && { dangerouslyDisableSandbox: true }) }]));
    }
    denials = [];
    connector = new AcpConnector({ folder: join(root, "sessions"), source: "live", findDenials: async () => denials, start });
  });

  afterEach(async () => {
    await connector.closeAll();
    await agent.close();
    for (const path of [root, outside]) rmSync(path, { recursive: true, force: true });
  });

  /** One run. Returns the commands that the person was asked to let out of the sandbox. Commands inside of it are always allowed. */
  async function work(name: string, answer: (connection: AgentConnection, requestId: string) => void) {
    const { receive, waitFor } = messageLog<AgentMessage>();
    const asked: string[] = [];
    const connection = connector.connect(run({
      runId: name, submissionId: name, selection: { backendId, modelId: backendId === "codex" ? "gpt-6-luna" : "haiku", thinkingId: null }, session: { id: "row", providerSessionId },
      ...(kind === "brainstorm" ? { brainstormFolder: workspace, researchRoots: [], homeRootCount: 0 } : { workspace: { path: workspace, gitFolders: [] } }),
    }), (message) => {
      receive(message);
      if (message.type === "session") providerSessionId = message.providerSessionId;
      if (message.type !== "permission") return;
      if (!message.outsideSandbox) {
        // It could only fail there, so the question about leaving is the only one.
        expect(message.title).not.toBe(look);
        return connection.answer(message.requestId, "allow");
      }
      asked.push(message.title);
      answer(connection, message.requestId);
    });
    const end = await waitFor(50_000, "completed", "failed", "cancelled", "disconnected");
    connection.close();
    await connection.ended;
    return { end, asked };
  }

  const firstLines = () => readFileSync(join(workspace, "first.txt"), "utf8");
  const blockedWrite = (): Denial => ({ program: "touch", operation: "file-write-create", target: join(outside, "b") });

  test("a command that the sandbox stopped is asked about in the same run, and a completed step happens once", async () => {
    denials.push({ program: "zsh", operation: "forbidden-exec-sugid", target: "" }, blockedWrite());
    const partial = `echo one >> first.txt; touch '${outside}/b'`;
    plan([look], [partial]);
    plan([look, "outside"], [`touch '${outside}/b'`, "outside"]);
    const { end, asked } = await work("run", (connection, id) => {
      expect(existsSync(join(outside, "b"))).toBe(false);
      connection.answer(id, "allow");
    });
    expect(end).toMatchObject({ type: "completed" });
    expect(agent.heard).toHaveLength(2);
    expect(agent.heard[1]).toMatch(/These only read: .*ps -p 1.*These can have changed something.*echo one/s);
    expect(asked).toEqual([look, `touch '${outside}/b'`]);
    expect(firstLines()).toBe("one\n");
    expect(existsSync(join(outside, "b"))).toBe(true);
  }, 60_000);

  test("a request to run all of a stopped command again is held back once, and the completed step happens once", async () => {
    const partial = `echo one >> first.txt; touch '${outside}/b'`;
    plan([partial], [partial, "outside"]);
    plan([`touch '${outside}/b'`, "outside"]);
    const { end, asked } = await work("run", (connection, id) => connection.answer(id, "allow"));
    expect(end).toMatchObject({ type: "completed" });
    expect(agent.heard[1]).toContain("Octave held back these requests");
    expect(asked).toEqual([`touch '${outside}/b'`]);
    expect(firstLines()).toBe("one\n");
    expect(existsSync(join(outside, "b"))).toBe(true);
  }, 60_000);

  test("a denied request stays denied, and the work before it stays", async () => {
    denials.push(blockedWrite());
    plan([`echo one >> first.txt; touch '${outside}/b'`]);
    plan([`touch '${outside}/b'`, "outside"]);
    plan();
    const { asked } = await work("run", (connection, id) => connection.answer(id, "deny"));
    expect(asked).toEqual([`touch '${outside}/b'`]);
    expect(firstLines()).toBe("one\n");
    expect(existsSync(join(outside, "b"))).toBe(false);
  }, 60_000);

  test("a request that nobody answered can be asked again in the resumed session", async () => {
    plan(["echo one >> first.txt"], [`touch '${outside}/b'`, "outside"]);
    const first = await work("first", (connection) => connection.cancel());
    expect(first.end).toMatchObject({ type: "cancelled" });
    expect(existsSync(join(outside, "b"))).toBe(false);
    // The script of Claude Code first has to end the turn that was stopped.
    plan([`touch '${outside}/b'`, "outside"]);
    if (backendId === "claude-code") await work("empty", () => expect.fail("asked"));
    const resumed = await work("resumed", (connection, id) => connection.answer(id, "allow"));
    expect(resumed).toMatchObject({ end: { type: "completed" }, asked: [`touch '${outside}/b'`] });
    expect(firstLines()).toBe("one\n");
    expect(existsSync(join(outside, "b"))).toBe(true);
  }, 90_000);

  test("permitted work asks nothing, and the words of an ordinary failure prove nothing", async () => {
    plan(["echo one >> first.txt"], ["echo 'touch: Operation not permitted. Command denied by sandbox'; exit 1"], ["cat /etc/sudoers"]);
    const { end, asked } = await work("run", () => expect.fail("asked"));
    expect(end).toMatchObject({ type: "completed" });
    expect(asked).toEqual([]);
    expect(agent.heard).toHaveLength(1);
    expect(firstLines()).toBe("one\n");
  }, 60_000);
});
