import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import type { FakeCodex } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { createRepository, git, write } from "../../packages/core/test/support/repository.ts";
import { newId } from "../../tools/launch.ts";
import { playAlone } from "./self-playing.ts";

const wait = (time: number) => new Promise<void>((done) => setTimeout(done, time).unref());
const isCheckout = (folder: string) => existsSync(join(folder, "src/price.ts"));

/** A small repository with edits that are not committed. */
export function createShop(root: string) {
  createRepository(root, { "src/price.ts": "export const price = 1;\n", "README.md": "# Shop\n" });
  write(root, { "README.md": "# Shop, which I am rewriting\n", "notes.txt": "Only for me\n" });
  return root;
}

/**
 * Stand-ins that really edit and commit in the checkout of an implementation, by themselves. Claude Code asks before it commits
 * its first change. Everywhere else, they only talk.
 */
export function implementAlone(agent: FakeClaude | FakeCodex, step = 3000) {
  void (agent instanceof FakeClaude ? implementWithClaude(agent, step) : implementWithCodex(agent, step));
}

/** One change to a file, and a second one for each later message. */
function edit(folder: string, count: number) {
  const path = join(folder, "src/price.ts");
  writeFileSync(path, `${readFileSync(path, "utf8")}export const ${count === 1 ? 'currency = "EUR"' : `change${newId()} = true`};\n`);
}
const commit = (folder: string) => {
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", "Add the currency");
};

async function implementWithClaude(claude: FakeClaude, step: number) {
  while (claude.received.length === 0) await wait(50);
  if (!isCheckout(claude.folder)) return playAlone(claude, step);
  const [first] = claude.received;
  const isFirst = !claude.resumed;
  claude.takes(first!);
  claude.init();
  // The real one looks around with commands that only read, and does not ask for those.
  claude.usesTool("look", { name: "Bash", input: { command: "git status && cat src/price.ts" } });
  claude.toolEnds("look");
  claude.says("I am changing `src/price.ts`.");
  await Promise.race([wait(step), stopped(claude)]);
  if (claude.interrupts.length === 0) {
    edit(claude.folder, isFirst ? 1 : 2);
    if (isFirst) {
      const command = { name: "Bash", input: { command: "git commit --all --message 'Add the currency'" } };
      claude.usesTool("commit", command);
      const answer = await Promise.race([claude.asks("commit", command), stopped(claude)]);
      if (answer?.["behavior"] === "allow") commit(claude.folder);
      claude.toolEnds("commit");
      claude.says(answer?.["behavior"] === "allow" ? "It is committed." : "Then it stays uncommitted.");
    } else claude.says("I changed one more line, and did not commit it.");
  }
  if (claude.interrupts.length > 0) claude.aborted([first!], 300);
  else claude.result([first!], 900);
  claude.idle();
}

async function implementWithCodex(codex: FakeCodex, step: number) {
  while (codex.starts.length === 0) await wait(50);
  const folder = codex.thread["cwd"] as string;
  if (!isCheckout(folder)) return playAlone(codex, step);
  const [first] = codex.starts;
  const { turnId } = first!;
  codex.records(first!);
  codex.says(turnId, "I am changing `src/price.ts`.");
  await Promise.race([wait(step), stopped(codex)]);
  if (codex.interrupts.length > 0) return codex.completes(turnId, "interrupted");
  edit(folder, 2);
  codex.says(turnId, "I changed one line, and did not commit it.");
  codex.uses(turnId, 700);
  codex.completes(turnId);
}

async function stopped(agent: { interrupts: unknown[] }) {
  while (agent.interrupts.length === 0) await wait(50);
  return undefined;
}
