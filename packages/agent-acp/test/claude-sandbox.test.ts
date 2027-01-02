import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { processes, sensitive } from "../src/diagnostics.ts";
import { scriptedClaude, type ToolUse } from "./scripted-claude.ts";
import { messageLog, run } from "./support.ts";

// The rules in question belong to the installed Claude Code, so an update of it has to pass these.
const onMac = test.runIf(process.platform === "darwin");
const inspect = [...processes][0]!;
const bash = (command: string, extra = {}): ToolUse => ["Bash", { command, ...extra }];

let root: string;
let repository: string;
let workspace: string;
let claude: Awaited<ReturnType<typeof scriptedClaude>>;
let connector: AcpConnector;
let within: string[];
let providerSessionId: string | null;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "octave-sandbox-")));
  repository = join(root, "repository");
  workspace = join(root, "workspace");
  for (const path of [join(root, "home"), repository, workspace]) mkdirSync(path);
  execFileSync("git", ["init", "-q", repository]);
  within = [];
  providerSessionId = null;
  claude = await scriptedClaude(join(root, "home"));
  connector = new AcpConnector({ folder: join(root, "sessions"), source: "live", start: (provider, cwd) => claude.start(provider, cwd, within) });
});

afterEach(async () => {
  await connector.closeAll();
  await claude.close();
  rmSync(root, { recursive: true, force: true });
});

/** Uses the tools in one turn of a brainstorm. The person allows whatever they are asked, unless it contains "denied". */
async function brainstorm(name: string, ...uses: ToolUse[]) {
  return work("brainstorm", name, ...uses);
}

async function work(kind: "brainstorm" | "implementation", name: string, ...uses: ToolUse[]) {
  const { messages, receive, waitFor } = messageLog<AgentMessage>();
  const before = claude.results.length;
  claude.plan(...uses);
  const asked: string[] = [];
  const outside: string[] = [];
  const connection = connector.connect(run({
    runId: name, submissionId: name, selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null }, session: { id: "row", providerSessionId },
    ...(kind === "brainstorm" ? { brainstormFolder: workspace, researchRoots: [repository], homeRootCount: 1 } : { workspace: { path: workspace, gitFolders: [] } }),
  }), (message) => {
    receive(message);
    if (message.type === "session") providerSessionId = message.providerSessionId;
    if (message.type !== "permission") return;
    asked.push(message.title);
    if (message.outsideSandbox) outside.push(message.title);
    connection.answer(message.requestId, message.title.includes("denied") ? "deny" : "allow");
  });
  const end = await waitFor(50_000, "completed", "failed", "disconnected");
  connection.close();
  await connection.ended;
  return {
    end, asked, outside, results: claude.results.slice(before),
    blocked: messages.flatMap((message) => message.type === "blocked" ? [message.title] : []),
    finished: messages.flatMap((message) => message.type === "activity" && message.status === "completed" ? [message.title] : []),
  };
}

onMac("a command of Claude Code writes in the workspace, and in an attached repository only when the person allows it, also after a resume", async () => {
  const silent = [
    bash(`touch '${repository}/a'`),
    bash(`cd '${repository}' && touch f`),
    bash(`echo x > '${repository}/i'`),
  ];
  const exit = bash(`touch '${repository}/denied'`, { dangerouslyDisableSandbox: true });
  const inspections = [
    bash(`${inspect}; touch '${repository}/b'`),
    bash(`${inspect} && touch '${repository}/c'`),
    bash(`${inspect} | tee '${repository}/d'`),
    bash(`${inspect} > '${repository}/e'`),
  ];
  for (const name of ["first", "resumed"]) {
    const { end, asked, outside, blocked, results } = await brainstorm(name,
      bash(`mkdir ${name} && echo sample > ${name}/note.txt`), ...silent, exit, ...inspections, bash(inspect), bash(`${inspect} > denied`),
      ["Write", { file_path: join(repository, "denied.txt"), content: "x" }],
      ["Edit", { file_path: join(workspace, "missing"), old_string: "a", new_string: "b" }],
      ["Write", { file_path: join(workspace, `${name}.txt`), content: "x" }],
    );
    expect(end).toMatchObject({ type: "completed" });
    expect(asked).toEqual([exit[1]["command"], ...inspections.map(([, { command }]) => command), `${inspect} > denied`, `Edit ${repository}/denied.txt`]);
    expect(outside).toEqual([exit[1]["command"]]);
    expect(blocked).toEqual([]);
    expect(results.map(({ isError }) => isError)).toEqual([false, ...silent.map(() => true), true, ...inspections.map(() => true), false, true, true, true, false]);
    expect(readdirSync(repository)).toEqual([".git"]);
    expect(existsSync(join(workspace, name, "note.txt"))).toBe(true);
    expect(existsSync(join(workspace, "denied"))).toBe(false);
  }
}, 120_000);

onMac("Claude Code changes the brief and a mockup with scripts without a question, and the conversation shows them", async () => {
  mkdirSync(join(workspace, "brief"));
  mkdirSync(join(workspace, "studio/meter"), { recursive: true });
  const files = { brief: join(workspace, "brief/brief.md"), page: join(workspace, "studio/meter/index.html"), design: join(workspace, "studio/meter/design.json") };
  writeFileSync(files.brief, "# Old\n");
  writeFileSync(files.page, "<p>old</p>\n");
  writeFileSync(files.design, '{"title":"Old"}\n');
  const change = `python3 - <<'PY'
import json
from pathlib import Path
for name in ["brief/brief.md", "studio/meter/index.html"]:
    path = Path(name)
    path.write_text(path.read_text().replace("Old", "New").replace("<p>old</p>", "<style>p{top:0}</style><p>new</p>"))
design = Path("studio/meter/design.json")
design.write_text(json.dumps({**json.loads(design.read_text()), "title": "New"}))
PY`;
  // Claude Code cannot tell in advance what this does.
  const check = "node -e \"const html=require('fs').readFileSync('studio/meter/index.html','utf8');for(const m of html.matchAll(/<style>([\\s\\S]*?)<\\/style>/g)){if(!m[1].includes('{'+'top'))process.exit(1)};console.log(\\`checked $(echo it)\\`)\"";
  const { asked, blocked, results, finished } = await brainstorm("scripts",
    bash(change), bash(check),
    bash("cat > studio/meter/a.css <<'EOF'\n.bar { top:0; margin-top: 4px }\nEOF"),
    bash("printf '%s' '.bar{top:0}' > studio/meter/b.css"),
    bash("curl -sS -m 5 https://denied.example"),
  );
  expect(asked).toEqual(["Network access to denied.example"]);
  expect(results.map(({ isError }) => isError)).toEqual([false, false, false, false, true]);
  expect(results[1]!.text).toContain("checked it");
  expect(blocked).toEqual([]);
  expect(readFileSync(files.brief, "utf8")).toBe("# New\n");
  expect(readFileSync(files.page, "utf8")).toBe("<style>p{top:0}</style><p>new</p>\n");
  expect(JSON.parse(readFileSync(files.design, "utf8"))).toEqual({ title: "New" });
  expect(readFileSync(join(workspace, "studio/meter/a.css"), "utf8")).toContain("top:0");
  expect(readFileSync(join(workspace, "studio/meter/b.css"), "utf8")).toBe(".bar{top:0}");
  expect(finished).toHaveLength(4);
  expect(finished[0]).toContain("python3 -");
}, 60_000);

onMac("Git of Claude Code reads an attached repository without a question, and neither it nor a helper changes it", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", repository, "-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { encoding: "utf8" });
  const helper = join(root, "helper.sh");
  writeFileSync(helper, `#!/bin/sh\necho "helper ran"\ntouch '${repository}/helped' '${root}/helped'\nexit 0\n`);
  chmodSync(helper, 0o700);
  writeFileSync(join(repository, "note.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "Add a note");
  writeFileSync(join(repository, "note.txt"), "two\n");
  git("add", ".");
  writeFileSync(join(repository, "note.txt"), "three\n");
  const plain = await brainstorm("reads", bash(`git -C '${repository}' log --oneline`), bash(`cd '${repository}' && git diff`));
  expect(plain.asked).toEqual([]);
  expect(plain.results).toMatchObject([{ isError: false, text: expect.stringContaining("Add a note") }, { isError: false, text: expect.stringContaining("+three") }]);

  git("config", "diff.external", `'${helper}'`);
  const state = () => [git("show-ref", "--head"), git("status", "--porcelain"), git("config", "--list", "--local"), readdirSync(repository)];
  const before = state();
  const changes = await brainstorm("changes",
    bash(`git -C '${repository}' diff`),
    bash(`git -C '${repository}' -c user.name=Sample -c user.email=sample@example.invalid commit -m Second`),
    bash(`git -C '${repository}' config user.name Changed`),
    bash(`git -C '${repository}' branch other`),
  );
  expect(changes.asked).toEqual([]);
  expect(changes.results[0]!.text).toContain("helper ran");
  expect(changes.results.slice(1).map(({ isError }) => isError)).toEqual([true, true, true]);
  expect(state()).toEqual(before);
  expect(existsSync(join(root, "helped"))).toBe(false);
}, 60_000);

onMac("reading the arguments of processes asks, also as a part of a longer command or in a script", async () => {
  const [all] = sensitive;
  const commands = [all!, `echo denied; ${all}`, `sh -c '${all}' # denied`, `cat <<'EOF' | sh\n${all} # denied\nEOF`];
  const { asked, results } = await brainstorm("arguments", ...commands.map((command) => bash(command)));
  expect(asked).toEqual(commands);
  expect(results.map(({ isError }) => isError)).toEqual([false, true, true, true]);
}, 60_000);

onMac("without a sandbox only the command runs that the person lets out", async () => {
  // macOS lets no program inside a sandbox start another one.
  within = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"];
  const { asked, outside, results } = await brainstorm("unavailable", bash("touch ran"), bash("touch denied", { dangerouslyDisableSandbox: true }), bash("touch allowed", { dangerouslyDisableSandbox: true }));
  expect(asked).toEqual(["touch denied", "touch allowed"]);
  expect(outside).toEqual(asked);
  expect(results.map(({ isError }) => isError)).toEqual([true, true, false]);
  expect(results[0]!.text).toContain("The command did not run");
  expect(["ran", "denied", "allowed"].map((file) => existsSync(join(workspace, file)))).toEqual([false, false, true]);
}, 60_000);

onMac.each(["brainstorm", "implementation"] as const)("in %s an edit that a link leads out of the workspace asks the person", async (kind) => {
  const outside = join(root, "other");
  mkdirSync(outside);
  symlinkSync(outside, join(workspace, "link"));
  const { asked, results } = await work(kind, "link", ["Write", { file_path: join(workspace, "link/denied.txt"), content: "x" }], ["Write", { file_path: join(workspace, "own.txt"), content: "x" }]);
  expect(asked).toEqual([`Edit ${join(workspace, "link/denied.txt")}`]);
  expect(results.map(({ isError }) => isError)).toEqual([true, false]);
  expect(readdirSync(outside)).toEqual([]);
}, 60_000);
