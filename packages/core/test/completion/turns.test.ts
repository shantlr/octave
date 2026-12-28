import type { ReviewResults } from "@octave/contracts";
import { expect, test } from "vitest";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { git, write } from "../support/repository.ts";
import { commit, eventually } from "./fixture.ts";
import { merge, prepared } from "./setup.ts";

test("turns survive a merge that failed, and a successful one releases them while the session stays open", async () => {
  const { octave, root, discussionId, checkout, repositoryId } = await prepared({ change: null });
  const turns = () => octave.workspace().turns.filter((turn) => turn.discussionId === discussionId);
  const refs = () => git(root, "for-each-ref", "refs/octave").trim();
  octave.agent.waits = true;
  octave.handle({ type: "message.submit", discussionId, submissionId: "submission-2", text: "Raise it", selection: sampleSelection });
  await eventually(() => octave.agent.open.length === 1, "the agent");
  commit(checkout, { "price.txt": "11\n" });
  octave.agent.open.pop()!();
  await eventually(() => turns().at(-1)?.state === "finished", "the turn");
  const { runId } = turns().at(-1)!;
  const changed = async () => {
    const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId, runId }) as ReviewResults["review.files"];
    return result.status === "loaded" ? result.changes.files.map(({ path }) => path) : result.reason;
  };
  expect(await changed()).toEqual(["price.txt"]);

  // Another file is in the way of the merge.
  await eventually(async () => (await octave.preview(discussionId)).token !== null, "a merge that is possible");
  const { token } = await octave.preview(discussionId);
  write(root, { "price.txt": "mine\n" });
  expect((await merge(octave, discussionId, { token: token! })).status).toBe("rejected");
  expect(await changed()).toEqual(["price.txt"]);
  expect(refs()).not.toBe("");

  git(root, "checkout", "--quiet", "--", "price.txt");
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(turns()).toEqual([]);
  expect(await changed()).toBe("unknown-turn");
  await eventually(() => refs() === "", "the release");
  expect(octave.workspace().discussions.find(({ id }) => id === discussionId)!.closedAt).toBeNull();
});
