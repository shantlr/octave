import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, type Instance } from "./lab.ts";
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
export async function openLegacyExperiment(octave: Instance, claudeCode: AgentSelection, brief: { question: string; criteria: string }) {
  const workspace = (app: Instance) => app.page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace());
  // Existing sessions created by the former goal-based launcher remain readable.
  await octave.page.evaluate(async ([discussionId, selection, goal]) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    const repositoryId = (await bridge.getWorkspace()).repositories[0]!.id;
    const look = await bridge.implementations.look(repositoryId);
    if (look.status !== "found") throw Error("Missing test repository");
    const { ref, commit } = look.base.branches.find(branch => branch.name === "main")!;
    await bridge.implementations.launch({ launchId: "legacy", repositoryId, baseRef: ref, targetRef: ref, base: commit, selection, setupCommand: null, source: { type: "goal", experiment: true, goal, discussionId } });
  }, [fixtureIds.diagnostics, claudeCode, brief.question + "\n\nWhat to judge\n" + brief.criteria] as const);
  await expect.poll(async () => (await workspace(octave)).implementations.length).toBe(1);
  await octave.page.getByText((await workspace(octave)).implementations[0]!.scope.title, { exact: true }).first().click();
}

export function createShop(root: string) {
  createRepository(root, { "src/price.ts": "export const price = 1;\n", "README.md": "# Shop\n" });
  write(root, { "README.md": "# Shop, which I am rewriting\n", "notes.txt": "Only for me\n" });
  return root;
}

/**
 * Stand-ins that really edit and commit in the checkout of an implementation, by themselves. In Ask mode Claude Code asks before
 * committing its first change. Everywhere else, they only talk.
 */
export function implementAlone(agent: FakeClaude | FakeCodex, step = 3000) {
  void (agent instanceof FakeClaude ? implementWithClaude(agent, step) : implementWithCodex(agent, step));
}

/** What a review asks for before a merge. Undefined for any other message. */
function prepareMerge(folder: string, text: string) {
  if (text.includes("Check which Git operation is unfinished")) return "A merge is waiting for a commit. Review it before continuing.";
  if (text.includes("Commit the listed changes on ")) {
    commit(folder, "Change one more line");
    return "I committed the files that you named, and left nothing out.";
  }
  const target = /Merge commit ([0-9a-f]{40,64}) into/.exec(text)?.[1];
  if (!target) return undefined;
  git(folder, "merge", "--quiet", "--strategy-option", "ours", "--message", "Merge the destination", target);
  return "I merged it. Where both had changed the same line, the line of this branch stays.";
}

/** What a separate request for the message of a squash gets. Undefined for any other message. */
const squashMessage = (text: string) => (text.includes("<approved-scope>") && text.includes("<final-diff>") ? JSON.stringify({ message: "Add the currency" }) : undefined);

/** One change to a file, and a second one for each later message. */
function edit(folder: string, count: number) {
  const path = join(folder, "src/price.ts");
  writeFileSync(path, `${readFileSync(path, "utf8")}export const ${count === 1 ? 'currency = "EUR"' : `change${newId()} = true`};\n`);
}
const commit = (folder: string, message = "Add the currency") => {
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", message);
};

async function implementWithClaude(claude: FakeClaude, step: number) {
  while (claude.received.length === 0) await wait(50);
  const [first] = claude.received;
  const message = squashMessage(first!.text);
  if (message) {
    claude.takes(first!);
    claude.init();
    claude.says(message);
    claude.result([first!], 300);
    return claude.idle();
  }
  if (!isCheckout(claude.folder)) return playAlone(claude, step);
  const isFirst = !claude.resumed;
  claude.takes(first!);
  claude.init();
  // The real one looks around with commands that only read, and does not ask for those.
  claude.usesTool("look", { name: "Bash", input: { command: "git status && cat src/price.ts" } });
  claude.toolEnds("look");
  claude.says("I am changing `src/price.ts`.");
  await Promise.race([wait(step), stopped(claude)]);
  const prepared = claude.interrupts.length === 0 ? prepareMerge(claude.folder, first!.text) : undefined;
  if (prepared) claude.says(prepared);
  else if (claude.interrupts.length === 0) {
    edit(claude.folder, isFirst ? 1 : 2);
    if (isFirst) {
      const command = { name: "Bash", input: { command: "git commit --all --message 'Add the currency'" } };
      claude.usesTool("commit", command);
      const answer = claude.mode === "auto" ? { behavior: "allow" } : await Promise.race([claude.asks("commit", command), stopped(claude)]);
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
  const [first] = codex.starts;
  const message = squashMessage(first!.text);
  if (message) {
    codex.records(first!);
    codex.says(first!.turnId, message);
    codex.uses(first!.turnId, 300);
    return codex.completes(first!.turnId);
  }
  if (!isCheckout(folder)) return playAlone(codex, step);
  const { turnId } = first!;
  codex.records(first!);
  codex.says(turnId, "I am changing `src/price.ts`.");
  await Promise.race([wait(step), stopped(codex)]);
  if (codex.interrupts.length > 0) return codex.completes(turnId, "interrupted");
  const prepared = prepareMerge(folder, first!.text);
  if (!prepared) edit(folder, 2);
  codex.says(turnId, prepared ?? "I changed one line, and did not commit it.");
  codex.uses(turnId, 700);
  codex.completes(turnId);
}

async function stopped(agent: { interrupts: unknown[] }) {
  while (agent.interrupts.length === 0) await wait(50);
  return undefined;
}

/** The review of an implementation has its own tests. */
export async function mergeWork({ page }: Instance, discussionId: string, message: string) {
  const token = () => page.evaluate(async (id) => {
    const answer = await (globalThis as unknown as { octave: OctaveBridge }).octave.completion.look(id);
    return answer.status === "found" && answer.look.status === "open" ? answer.look.preview.token : null;
  }, discussionId);
  await expect.poll(token).not.toBeNull();
  expect(await page.evaluate(([id, token, message]) => (globalThis as unknown as { octave: OctaveBridge }).octave.completion.merge(id, `merge-${id}`, token, false, message), [discussionId, (await token())!, message] as const)).toMatchObject({ status: "merged" });
}
