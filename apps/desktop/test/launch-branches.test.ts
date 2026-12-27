import { expect, test, vi } from "vitest";
import { baseRequests, launchBranches, type Look } from "../src/renderer/implementation/launch-branches.ts";

test("a slow initial lookup cannot replace a newer focus refresh, and closing cancels pending updates", async () => {
  const initial = Promise.withResolvers<Look>();
  const latest: Look = { status: "found", base: { branches: [], editedFiles: 0, setupCommand: null } };
  const look = vi.fn<() => Promise<Look>>().mockReturnValueOnce(initial.promise).mockResolvedValue(latest);
  const received: Look[] = [];
  const requests = baseRequests(look, (answer) => received.push(answer));
  const first = requests.refresh();
  await requests.refresh();
  expect(received).toEqual([latest]);
  initial.reject(new Error("slow failure"));
  await first;
  expect(received).toEqual([latest]);
  const pending = requests.refresh();
  requests.cancel();
  await pending;
  expect(received).toEqual([latest]);
});

const branches = ["main", "release", "work"].map((name) => ({
  ref: "refs/heads/" + name, name, commit: name, subject: name, committedAt: "", isCurrent: name === "main", canReceive: name !== "work",
}));
const main = "refs/heads/main";
const release = "refs/heads/release";
const work = "refs/heads/work";
const gone = "refs/heads/gone";

test("the configured destination stays selected when starting elsewhere", () => {
  expect(launchBranches(branches, release).branch?.ref).toBe(release);
  const result = launchBranches(branches, release, { start: work });
  expect(result.branch?.ref).toBe(work);
  expect(result.target?.ref).toBe(release);
  expect(result.targets.map(({ ref }) => ref)).toEqual([main, release]);
  expect(launchBranches(branches, release, { destination: work }).target).toBeUndefined();
});

test("a missing configured branch requires explicit replacements for both choices", () => {
  expect(launchBranches(branches, gone)).toMatchObject({ missingRef: gone, branch: undefined, target: undefined });
  expect(launchBranches(branches, gone, { start: main })).toMatchObject({ missingRef: null, target: undefined });
  expect(launchBranches(branches, gone, { start: main, destination: release }).target?.ref).toBe(release);
  expect(launchBranches([], gone).missingRef).toBeNull();
});

test("only an unchosen start defaults to the current branch", () => {
  expect(launchBranches(branches, null).branch?.ref).toBe(main);
  expect(launchBranches(branches, null, { start: release }).target?.ref).toBe(release);
  const missing = launchBranches(branches, null, { start: gone });
  expect(missing).toMatchObject({ missingRef: gone, branch: undefined, target: undefined });
  const explicit = launchBranches(branches, main, { start: gone, destination: release });
  expect(explicit.branch).toBeUndefined();
  expect(explicit.target?.ref).toBe(release);
  expect(launchBranches(branches, main, { destination: gone }).target).toBeUndefined();
});
