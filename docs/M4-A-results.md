# M4-A results

Octave's core can give each implementation its own branch and checkout, survive a crash at any step, and remove a checkout without losing work. Nothing uses it yet: no window, agent, setting or migration knows about it, and `@octave/core` does not export it.

    person's repository                     Octave's data root
    ───────────────────                     ──────────────────
    main, edits, index   ◄── never touched  worktree-records/   private records and locks
         │ base, pinned once                checkouts/<repository>/
         ├── octave/discount-7434… ───────►   discount-7434…/
         └── octave/tax-b340… ────────────►   tax-b340…/

## Check it

    pnpm typecheck
    pnpm exec vitest run packages/core/test/worktrees
    pnpm test
    node --disable-warning=ExperimentalWarning packages/core/test/worktrees/demo.ts

The demo makes a repository in a temporary folder and deletes it at the end. `--keep` leaves it there and prints its place. It stops with an error if any of its claims is wrong:

1. The original has staged, unstaged and untracked work.
2. Four processes ask at once for two implementations. They get two checkouts at one base.
3. Both change the same file. The same check gives another answer in each folder.
4. The original has the same branch, commit, index bytes, files, stashes and configuration.
5. Cleanup is refused while an agent works there and edits are not committed.
6. After a commit, cleanup removes the checkout. The branch and commit stay.

The tests use real Git repositories in a folder with spaces and an accent. For interruptions, a separate process kills itself with `SIGKILL` after each step.

## API

Import from `packages/core/src/worktrees/index.ts`.

| Call | Effect |
| --- | --- |
| `new Worktrees({ root, record?, lockTimeoutMs?, afterStep? })` | Opens the records. `root` must belong to Octave alone |
| `prepare({ repositoryId, implementationId, location, baseRef })` | Returns the binding. The same request always returns the same one |
| `inspect(key)` | Says `ready`, `unfinished`, `blocked` or `removed`, with the reason. Changes nothing |
| `recover(key, resolution?)` | Finishes what was recorded, releases a writer of a crashed Octave when no program is left inside, then inspects. A resolution is a decision of the person |
| `keys()`, `recoverOne(key)` | The same for one record at a time, at the start of the app. A slow or broken one does not stop the others |
| `openWriter(key)` | The gate before an agent runs. Checks the checkout and allows one writer. Returns `release()` and `gitFolders`, which an agent in a sandbox must be able to write |
| `cleanup(key)` | Removes the checkout with its ignored files, only when the person asked |
| `close()` | Refuses while a writer is open |

A key is `{ repositoryId, implementationId }`. The binding has the repository ID and its canonical Git folder, the implementation ID, branch, base ref, pinned commit and canonical path.

`openWriter` is an addition to the four calls in the brief. Cleanup cannot check for an active writer unless writers announce themselves.

`baseRef` is a local branch or a full name in `refs/heads`, `refs/tags` or `refs/remotes`. `HEAD` is refused, because its meaning changes with the person's checkout.

| Resolution | When |
| --- | --- |
| `recreate` | The checkout is missing or was cleaned up. Uses its branch. Staged edits and merge conflicts come back if Git still has them |
| `accept-checkout` | The folder was replaced by its own copy, for example from a backup |
| `accept-repository` | The person's repository was replaced by its own copy, for example from a backup. A clone does not count |
| `writer-stopped` | Octave crashed while an agent worked, a program is still inside or nobody can tell, and the person confirms that it is no agent |

## How it stays safe

    request ─► checks ─► record ─► branch ─► linked folder ─► token ─► files ─► ready
                 │         │          │            │            │
              refused,   on disk   token in     token in      in Git's folder
              no trace   first     its reflog   Git's lock    of the worktree

- **Ownership.** Each record has a random token. The branch and the worktree carry it from their first moment, so recovery can tell Octave's half-made work from something a person made with the same name.
- **One at a time.** Operations of one repository take turns, in all processes. The operating system releases the lock when a process dies.
- **Recovery writes only files that are missing.** A file that is there and differs blocks it.
- **Removal happens in two steps.** The checked folder first moves to `removing/` in the data root, in one step. Then `git worktree remove` deletes it, without `--force`. A crash never leaves half a checkout at the real path. `recover` puts back a checkout that had not moved, and finishes the removal of one that had. Octave itself only deletes what is left of Git's own folder for that worktree. There is no prune, and nothing runs in the background.
- **Git that outlives a crash is waited for.** Its arguments contain the token of the record, so recovery can see it.
- **Git runs without a shell, hooks, prompts or transports.** `GIT_*` variables of the caller do not reach it.

## After a crash

    Octave starts again ─► recoverOne() ─► is a program still inside the checkout?
                                             ├─ no ───────► ready, the next agent may start
                                             └─ yes, or
                                                unknown ──► writer-unconfirmed, until it ends or the person decides

Edits, staged files and commits stay as the agent left them. Continuing the agent's own session is not part of this service. The core already keeps session IDs for that.

## Failure states

A refusal is a `WorktreeError`. Its `message` says what to do and can contain paths. `inspect` and `recover` return the same codes in `issue`.

| Codes | Meaning |
| --- | --- |
| `invalid-id`, `invalid-base`, `base-missing`, `base-unborn`, `base-not-a-commit` | Correct the request. Nothing was recorded |
| `conflicting-request`, `repository-mismatch` | A known ID came with another base or repository |
| `unknown-implementation` | It was never prepared |
| `unsafe-path` | The path is relative, a link, open to others, or the root and the repository contain each other |
| `repository-missing`, `repository-unreadable`, `repository-replaced` | The repository is gone, not a top folder with files, or another one is at its place |
| `branch-collision`, `branch-in-use`, `branch-missing`, `branch-changed` | The branch is not Octave's, is checked out elsewhere, is gone, or the checkout is not on it |
| `directory-occupied`, `checkout-missing`, `checkout-moved`, `checkout-replaced`, `checkout-unconfirmed` | The folder is not the one that Octave made |
| `creation-unfinished`, `creation-damaged`, `files-uncertain`, `index-locked` | The preparation was interrupted. `recover` finishes the first one, the others need the person |
| `cleanup-refused` | `blockers` has every reason at once |
| `cleanup-unfinished`, `cleanup-leftover`, `removed` | The cleanup was interrupted, something in the folder that was set aside could not be deleted, or it is done |
| `writer-active`, `writer-unconfirmed` | An agent works there, or maybe still does |
| `resolution-not-applicable` | The resolution does not fit the current state |
| `busy`, `git-unavailable`, `git-failed`, `records-newer`, `records-unreadable`, `unexpected` | The surroundings |
| `root-moved` | The data root was moved. Move it back |

Cleanup is also refused for `tracked-edits`, `untracked-files`, `submodule-changes`, `submodule-data`, `hidden-edits-possible` (assume-unchanged or skip-worktree), `private-refs`, `unsaved-commits`, `git-operation-unfinished`, `checkout-locked`, `process-inside` and `use-unknown`.

## Diagnostics

`record` receives the operation, IDs, steps, fixed codes, counts and durations. It never receives a path, branch, file name, file content or Git output. `error.gitOutput` has what Git printed and can name files, so show it to the person and do not log it.

    { operation: "cleanup", outcome: "refused", reason: "cleanup-refused",
      blockers: [{ code: "tracked-edits", count: 1 }], repositoryId, implementationId, durationMs }

## Found on the way

When Git cannot delete a file of a worktree, it still deletes its own folder for that worktree. The first version then reported a foreign folder. It now reports `cleanup-leftover`, and the person deletes the rest.

Two code reviews before the first commit found 29 more problems, all fixed. The ones that could have done harm:

| Problem | Root cause |
| --- | --- |
| Cleanup did not see a program inside a path with an accent | Without a UTF-8 locale, as in an app opened from Finder, `lsof` writes accents as codes |
| `recreate` took a branch that a person had made | It checked that the branch exists, not who made it |
| Hooks from Git's configuration ran | `core.hooksPath` turns off hook files only |
| Files vanished later when the original is a sparse checkout | `git worktree add` copies the sparse settings |
| The data root could be inside the working folder | With a separate Git folder, `git worktree list` does not name the working folder |
| A cleanup from before a crash deleted new work | Git kept running after Octave was killed, and recovery had already said `ready` |
| Commits made without a branch were lost with the checkout | Only the checkout's own history of `HEAD` knew them |
| After a crash, a second agent could join the first | Recovery looked for programs in whatever folder was at the path |
| One broken repository stopped the recovery of all others | `recoverAll` did not catch errors per record |

While the second round was fixed, about 120 cleanups were killed at different moments, each followed by a recovery and new work. That found the case of a Git that had only just started. A short version is in the tests.

## With real agents

On 2026-12-26, Claude Code (Haiku) and Codex (Luna) each got two short messages in checkouts of a throwaway repository, outside the temporary folder.

    node --disable-warning=ExperimentalWarning packages/agent-acp/live/worktrees.ts --live   # uses your subscription

| Question | Answer |
| --- | --- |
| Do they stay in their checkout? | Yes. Both edited the same file at the same time, and the original stayed byte for byte the same |
| Does Claude Code commit there? | Yes, with one request for permission |
| Does Codex commit there? | Yes, since `gitFolders`. It failed in the first run, because its sandbox ends at the checkout, and Git keeps the data of a linked checkout in the original repository |
| What is left when Octave is killed during a command? | Both agents ended by themselves. The checkout was free after 3.4 s (Claude Code) and 2.6 s (Codex), and never while something still ran. The rest of the command did not run |
| Does cleanup work afterwards? | Yes, for both |

The finished messages used 33,504 and 38,811 tokens. A killed agent cannot report, so the shared list counts those two with their limit of 200,000 each.

`gitFolders` are four folders: Git's objects, its folder of this worktree, and the `octave` branches with their history. With them as `sandbox_workspace_write.writable_roots`, a commit worked in Codex's own sandbox (`codex sandbox`, without a model). Hooks, configuration, `main` and the original files stayed closed. Git then prints a harmless line about `packed-refs.lock`. A second live run with Codex (`--live codex --edit-only`, 56,977 tokens) edited, committed without a question and left nothing behind.

## Limits

- Cleanup deletes ignored files, such as `node_modules`, build output and a local `.env`, without a question. The brief asked to refuse them. Patrick changed that after the review, because nearly every checkout has some.
- `process-inside` finds programs whose current folder is in the checkout. A program that only has a file open there is not found. An agent must go through `openWriter`.
- A large checkout makes other operations of the same repository wait, for at most two minutes by default.
- Git LFS files stay pointers, also when they are already on this computer. A partial clone with missing objects fails. Both would need the network.
- Filters in the person's Git configuration do run, because the repository is trusted.
- Commits that a person left behind on purpose without a branch also stop a cleanup, except those of a rebase.
- A sparse checkout is not taken over. The new checkout has all files.
- After a crash, an agent's helper program that works from a folder outside the checkout is not noticed.
- On a disk that ignores case, a repository with two names that differ only in case cannot be prepared and stays `unfinished`. A file that Git always shows as edited, such as one with mixed line ends, blocks cleanup.
- Bare repositories are refused.
- The behavior with partial clones and names that differ only in case follows from how Git is called. No test covers it.
- Tried on macOS with Git 2.54 and in a Linux container with Git 2.39. Windows is not supported.

## For the integration

1. Export it from `packages/core/package.json` or `index.ts`, and choose a root in the profile folder. Each profile needs its own.
2. Call `recoverOne()` for each of `keys()` at the start and show what is blocked.
3. Call `openWriter` before an agent starts, and `release` only after the agent and everything it started have ended. Start the agent with the checkout as its current folder, because recovery looks for it there.
4. Octave starts both agents so that they can only read. An implementation needs `acceptEdits` with `Edit`, `Write` and `Bash` for Claude Code, and `workspace-write` with `gitFolders` for Codex. The settings in `packages/agent-acp/live/worktrees.ts` are an example.
5. Do not trust "done". Codex may end normally although its commit failed, so check the branch.
6. Offer `writer-stopped` when a program is still inside after a crash.
