/**
 * Two implementations of one repository at the same time, in separate processes.
 * Uses a disposable repository, no network and no agent. Run it with:
 *
 *     node --disable-warning=ExperimentalWarning packages/core/test/worktrees/demo.ts [--keep]
 */
import { deepStrictEqual, notStrictEqual, strictEqual } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { WorktreeError, Worktrees, type WorktreeBinding } from "../../src/worktrees/index.ts";
import { commitAll, createFixture, git, makeDirty, runWorker, stateOf } from "./fixture.ts";

const say = (text: string) => console.log(text);
const fixture = createFixture();
const { folder, repository, root, request } = fixture;
const show = (path: string) => relative(folder, path);

/** The check of the project itself. It only knows the folder it runs in. */
const check = `
  import { readFileSync } from "node:fs";
  import { total } from "./price.mjs";
  const expected = Number(readFileSync("expected.txt", "utf8"));
  if (total(10) !== expected) { console.log(\`total(10) is \${total(10)}, expected \${expected}\`); process.exit(1); }
  console.log(\`total(10) is \${expected}\`);
`;
const runCheck = (path: string) => execFileSync(process.execPath, ["check.mjs"], { cwd: path, encoding: "utf8" }).trim();

try {
  writeFileSync(join(repository, "price.mjs"), "export const total = (price) => price;\n");
  writeFileSync(join(repository, "expected.txt"), "10\n");
  writeFileSync(join(repository, "check.mjs"), check);
  const base = commitAll(repository, "Add price and its check");
  makeDirty(repository);
  const before = stateOf(repository);
  say(`1. The person is on main at ${base.slice(0, 7)}, with staged, unstaged and untracked work`);

  const requests = ["discount", "tax"].map((implementationId) => ({ ...request, implementationId }));
  // Each one is asked for twice, as a double click or a second window would do.
  const answers = await Promise.all([...requests, ...requests].map((job) => runWorker({ root, request: job, action: "prepare" })));
  const [discount, tax, ...repeated] = answers.map(({ value }) => value as WorktreeBinding);
  if (!discount || !tax) throw new Error("The preparation failed.");
  deepStrictEqual(repeated, [discount, tax]);
  strictEqual(discount.base, base);
  strictEqual(tax.base, base);
  notStrictEqual(discount.path, tax.path);
  say("2. Four processes asked at once, two for each implementation. They got two checkouts:");
  for (const { branch, path } of [discount, tax]) say(`     ${branch}\n       ${show(path)}`);

  const worktrees = new Worktrees({ root });
  const writers = await Promise.all(requests.map((key) => worktrees.openWriter(key)));
  writeFileSync(join(discount.path, "price.mjs"), "export const total = (price) => price * 0.9;\n");
  writeFileSync(join(discount.path, "expected.txt"), "9\n");
  writeFileSync(join(tax.path, "price.mjs"), "export const total = (price) => price * 1.2;\n");
  writeFileSync(join(tax.path, "expected.txt"), "12\n");
  const results = [runCheck(discount.path), runCheck(tax.path), runCheck(repository)];
  deepStrictEqual(results, ["total(10) is 9", "total(10) is 12", "total(10) is 10"]);
  say(`3. Both changed price.mjs. The same check in each folder:\n     discount  ${results[0]}\n     tax       ${results[1]}\n     original  ${results[2]}`);

  deepStrictEqual(stateOf(repository), before);
  say("4. The original has the same branch, commit, index, files, stashes and configuration as before");

  const refusals = await blockersOf(worktrees, "discount");
  deepStrictEqual(refusals, ["writer-active", "tracked-edits"]);
  say(`5. Cleanup of discount is refused: ${refusals.join(", ")}`);

  const commits = [commitAll(discount.path, "Add a discount"), commitAll(tax.path, "Add tax")];
  for (const writer of writers) writer.release();
  strictEqual((await worktrees.cleanup(requests[0]!)).state, "removed");
  strictEqual(git(repository, "rev-parse", discount.branch), commits[0]);
  strictEqual(git(repository, "rev-parse", tax.branch), commits[1]);
  strictEqual(readFileSync(join(tax.path, "expected.txt"), "utf8"), "12\n");
  deepStrictEqual(stateOf(repository), before);
  say("6. After a commit and a release, cleanup removes the checkout. Its branch and commit stay, and tax is untouched");
  worktrees.close();

  say(`\nPassed. ${process.argv.includes("--keep") ? `Everything is in ${folder}` : "Run it with --keep to look at the folders."}`);
} finally {
  if (!process.argv.includes("--keep")) fixture.remove();
}

async function blockersOf(worktrees: Worktrees, implementationId: string) {
  try {
    await worktrees.cleanup({ ...request, implementationId });
  } catch (error) {
    if (error instanceof WorktreeError) return error.blockers.map(({ code }) => code);
    throw error;
  }
  return [];
}
