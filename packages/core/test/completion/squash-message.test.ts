import { join } from "node:path";
import { expect, test } from "vitest";
import type { CompletionResults } from "@octave/contracts";
import type { AgentMessage, AgentRun } from "../../src/agent.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { addRepository, commit, eventually, launch, type Octave } from "./fixture.ts";
import { direct, folder, open } from "./setup.ts";

const squash = { ...direct, method: "squash" } as const;
const usage = { totalTokens: 1200, inputTokens: 1000, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 200, contextTokens: null, contextLimit: null, costUsd: null, models: null };

/** An implementation with one commit, in a repository that states a convention. Its agent has not saved a message. */
async function working({ delivery = squash, files = {} }: { delivery?: typeof direct; files?: Record<string, string> } = {}) {
  const root = createRepository(join(folder, "app"), { "price.txt": "10\n", "AGENTS.md": "Use Conventional Commits.\n", ...files });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  const octave = open();
  const requests: { run: AgentRun; answer: (text: string) => void; send: (message: object) => void; isClosed: boolean }[] = [];
  Object.assign(octave.agent, {
    offersTool: () => true,
    canIsolate: () => true,
    connectIsolated: (run: AgentRun, receive: (message: AgentMessage) => void) => {
      let sequence = 0;
      const send = (message: object) => receive({ ...message, sequence: ++sequence } as AgentMessage);
      const request = { run, send, isClosed: false, answer: (text: string) => { send({ type: "text", text }); send({ type: "usage", usage }); send({ type: "completed" }); } };
      requests.push(request);
      return { source: "live" as const, answer() {}, cancel() { send({ type: "cancelled" }); }, close() { request.isClosed = true; } };
    },
  });
  const [repositoryId] = await addRepository(octave, root);
  await octave.complete({ type: "delivery.save", repositoryId: repositoryId!, delivery });
  const work = await launch(octave, repositoryId!);
  commit(work.checkout, { "price.txt": "11\n" });
  return { octave, root, repositoryId: repositoryId!, requests, ...work };
}

const toolOf = (run: AgentRun) => run.historyTools?.find(({ name }) => name === "draft_squash_message");

/** One more turn, in which the agent does `work` with the tool at hand. */
async function turn(octave: Octave, discussionId: string, work: (save: (message: unknown) => { isError: boolean }) => void) {
  octave.agent.waits = true;
  const count = octave.agent.runs.length;
  const submissionId = `turn-${count}`;
  expect(octave.handle({ type: "message.submit", discussionId, submissionId, text: "Go on", selection: sampleSelection })).toMatchObject({ status: "accepted" });
  await eventually(() => octave.agent.runs.length > count, "the agent");
  const tool = toolOf(octave.agent.runs.at(-1)!)!;
  work((message) => tool.call({ message }));
  octave.agent.open.pop()!();
  await eventually(() => octave.workspace().runs.every(({ status }) => status === "completed"), "the end of the turn");
  return tool;
}

async function ask(octave: Octave, discussionId: string, isRefresh = false): Promise<CompletionResults["completion.message"]> {
  const { token, uncommitted } = await octave.preview(discussionId);
  return octave.complete({ type: "completion.message", discussionId, token: token ?? uncommitted?.commitToken ?? "none", isRefresh });
}

test("the draft of the agent is there without another request, for as long as the changes are the same", async () => {
  const { octave, root, checkout, discussionId, requests } = await working();
  // Its last edits stay without a commit.
  const tool = await turn(octave, discussionId, (save) => {
    write(checkout, { "other.txt": "1\n" });
    expect(save("  ")).toMatchObject({ isError: true });
    expect(save(7)).toMatchObject({ isError: true });
    expect(save("fix: an earlier try")).toMatchObject({ isError: false });
    expect(save("feat(price): raise the price\r\n\r\nAnd another.\n")).toMatchObject({ isError: false });
  });
  expect(tool.call({ message: "too late" }).isError).toBe(true);
  const message = "feat(price): raise the price\n\nAnd another.";
  // Right after the turn, while its files may still be captured.
  const first = await ask(octave, discussionId);
  expect(first).toMatchObject({ status: "ready", message, commits: 2, files: 2 });
  // The person commits the same files, a turn only answers a question, and the destination gets another file.
  commit(checkout, {});
  await turn(octave, discussionId, () => {});
  commit(root, { "theirs.txt": "1\n" });
  expect(await ask(octave, discussionId)).toEqual({ ...first, commits: 2 });
  expect(requests).toHaveLength(0);

  // A follow-up that changes the files brings its own.
  await turn(octave, discussionId, (save) => {
    commit(checkout, { "price.txt": "12\n" });
    save("feat(price): raise the price twice");
  });
  expect(await ask(octave, discussionId)).toMatchObject({ message: "feat(price): raise the price twice", commits: 3 });
  expect(requests).toHaveLength(0);
});

test("without a draft for these changes, one request writes it, with the conventions of the repository first", async () => {
  const { octave, root, checkout, discussionId, requests } = await working();
  commit(root, { "theirs.txt": "1\n" }, "Plain words before");
  git(root, "switch", "--quiet", "-c", "side", "HEAD~1");
  commit(root, { "side.txt": "1\n" }, "From the side");
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "--no-ff", "-m", "A merge commit", "side");
  await turn(octave, discussionId, (save) => void save("feat: for the old files"));
  // An edit before the capture would still count as a part of the turn.
  await eventually(() => octave.workspace().turns.every(({ state }) => state === "finished"), "the capture");
  commit(checkout, { "price.txt": "12\n" });

  const opened = ask(octave, discussionId);
  await eventually(() => requests.length === 1, "the request");
  // The dialog was closed and opened again meanwhile.
  const again = ask(octave, discussionId);
  const { prompt } = requests[0]!.run;
  expect(prompt).toContain("AGENTS.md\n\nUse Conventional Commits.");
  expect(prompt).toContain("- Plain words before");
  expect(prompt).toContain("- From the side");
  expect(prompt).not.toContain("A merge commit");
  expect(prompt).toContain("<approved-scope>\nFix the price\n</approved-scope>");
  expect(prompt).toContain("+12");
  expect(prompt).not.toContain("theirs.txt");
  requests[0]!.answer('```json\n{"message": "feat(price): raise it to 12"}\n```');
  expect(await opened).toMatchObject({ status: "ready", message: "feat(price): raise it to 12" });
  expect(await again).toEqual(await opened);
  expect(await ask(octave, discussionId)).toEqual(await opened);
  expect(requests).toHaveLength(1);
  expect(octave.core.usageTotals({ discussionId }).totalTokens).toBe(1200);

  // Only the person asks for another one.
  const redrafted = ask(octave, discussionId, true);
  await eventually(() => requests.length === 2, "the second request");
  requests[1]!.answer('{"message": "feat(price): twelve"}');
  expect(await redrafted).toMatchObject({ message: "feat(price): twelve" });
  expect(await ask(octave, discussionId)).toMatchObject({ message: "feat(price): twelve" });
  expect(requests.every(({ isClosed }) => isClosed)).toBe(true);
});

test("a request that fails says so, keeps the saved draft, and is allowed nothing", async () => {
  const { octave, discussionId, requests } = await working();
  await turn(octave, discussionId, (save) => void save("feat: saved"));
  for (const fail of [
    (request: (typeof requests)[number]) => request.answer("Here it is: feat: x"),
    (request: (typeof requests)[number]) => request.send({ type: "permission", requestId: "p", title: "Run", detail: "rm" }),
    (request: (typeof requests)[number]) => request.send({ type: "failed", code: "usage-limit" }),
  ]) {
    const count = requests.length;
    const asked = ask(octave, discussionId, true);
    await eventually(() => requests.length > count, "the request");
    fail(requests.at(-1)!);
    expect(await asked).toMatchObject({ status: "failed", problem: "failed", commits: 1, files: 1 });
  }
  expect(await ask(octave, discussionId)).toMatchObject({ status: "ready", message: "feat: saved" });
  Object.assign(octave.agent, { canIsolate: () => false });
  expect(await ask(octave, discussionId, true)).toMatchObject({ status: "failed", problem: "drafting-unsupported" });
  expect(await octave.complete({ type: "completion.message", discussionId, token: "guess", isRefresh: false })).toEqual({ status: "rejected", reason: "stale" });
});

test("an answer that comes late never takes the place of a newer draft", async () => {
  const { octave, checkout, discussionId, requests } = await working();
  const asked = ask(octave, discussionId);
  await eventually(() => requests.length === 1, "the request");
  await turn(octave, discussionId, (save) => {
    commit(checkout, { "price.txt": "12\n" });
    save("feat: newer");
  });
  requests[0]!.answer('{"message": "feat: older"}');
  expect(await asked).toMatchObject({ message: "feat: older" });
  expect(await ask(octave, discussionId)).toMatchObject({ message: "feat: newer" });
  expect(requests).toHaveLength(1);
});

test("only an agent whose work is squashed gets the tool", async () => {
  const { octave, repositoryId, discussionId } = await working({ delivery: direct });
  const last = () => octave.agent.runs.at(-1)!;
  expect(last().historyTools).not.toHaveLength(0);
  expect(toolOf(last())).toBeUndefined();
  expect(await ask(octave, discussionId)).toEqual({ status: "rejected", reason: "stale" });
  await octave.complete({ type: "delivery.save", repositoryId, delivery: { ...squash, mode: "manual" } });
  await launch(octave, repositoryId);
  expect(toolOf(last())).toBeUndefined();
  await octave.complete({ type: "delivery.save", repositoryId, delivery: squash });
  await launch(octave, repositoryId);
  expect(toolOf(last())!.description).toContain("Follow the commit conventions that the repository states");
});
