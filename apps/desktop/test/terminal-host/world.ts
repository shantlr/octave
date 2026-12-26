import { realpathSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import { createFixture, makeDirty } from "../../../../packages/core/test/worktrees/fixture.ts";
import type { HostLaunch } from "./launch.ts";

/** A throwaway repository with unfinished work, and two checkouts that M4-A makes from it. */
export async function createHostWorld(parent?: string) {
  const fixture = createFixture(parent);
  makeDirty(fixture.repository);
  const worktrees = new Worktrees({ root: fixture.root });
  const keys = ["discount", "tax"].map((implementationId) => ({ repositoryId: "repo-1", implementationId }));
  const [discount, tax] = [await worktrees.prepare({ ...fixture.request, ...keys[0]! }), await worktrees.prepare({ ...fixture.request, ...keys[1]! })];
  worktrees.close();
  const profile = join(fixture.folder, "profile");
  mkdirSync(profile);
  const launch: Pick<HostLaunch, "profile" | "root" | "discussions"> = {
    profile: realpathSync.native(profile),
    root: fixture.root,
    discussions: [
      { id: "discussion-discount", title: "Add a discount", key: keys[0]! },
      { id: "discussion-tax", title: "Add tax", key: keys[1]! },
      { id: "discussion-idea", title: "Only an idea" },
    ],
  };
  return { ...fixture, bindings: { discount, tax }, launch };
}
