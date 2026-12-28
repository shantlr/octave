# M4-D results

Finished work of an implementation can be merged into a local branch from the review beside its discussion. Octave checks what really happened in Git, and can remove the worktree afterwards. The merge and the cleanup are saved apart, so a cleanup that fails never puts the merge in doubt.

    repository settings: way · branch · remove worktree
              │ prefills
              ▼
    launch: "Start from" + "Merge into" ──▶ saved with the implementation, later settings do not move it
              │
              ▼
    Review code ── Since launch ⟷ Merge result
              │         blocked: reason + next step (commit, resolve, choose)
              ▼
    "Merge into main" or "Squash and merge…"  the click approves exactly: both commits, the files of the result, the folder
              │
              ├─ 1 look again under the lock ── different? nothing happens
              ├─ 2 save the intent
              ├─ 3 Git moves the branch, once
              ├─ 4 ask Git: is it there? ── cannot tell? "Check again" / "It was not merged"
              ▼
    Merged into main · 81df7a2 ──▶ worktree removed
                               └─▶ Cleanup pending: "Retry cleanup" / "Keep worktree"

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario completion           # also implementation, review
    node tests/support/implementation-demo.ts /tmp/octave-merge    # by hand, agents play themselves

### Walkthrough

The demo contacts nobody. It makes a small repository, `/private/tmp/octave-merge/shop`, and prints its path. The last test of the scenario `completion` follows the same steps.

1. Point at "Octave" in the list, open its menu, and click "Quick fix…". Write `Add a currency`, click "Choose repository…" and pick the printed path (⌘⇧G takes a path). "Merge into" says `main`. If the agent is not Claude Code, change it. Click "Start".
2. After a few seconds, click "Allow once". The agent answers "It is committed."
3. Click "Review code". The bar says that your folder has 2 files with changes that are not committed. Octave does not touch them.
4. In a terminal, run `git -C /tmp/octave-merge/shop add --all && git -C /tmp/octave-merge/shop commit -m "My own work"`. The bar now says "main advanced by 1 commit", and asks how this repository is merged. Click "Direct local merge".
5. Send `One more line, please` in the discussion. The review says "One file has changes that are not committed." Click "Ask agent to commit". After a few seconds, it says "2 commits".
6. Click "Merge result" to see what `main` gets. "Remove the worktree after a merge" is ticked. Click "Squash and merge…", read the message, and click "Squash into main".
7. The discussion says "Merged into main" with the commit, and then "The worktree was removed." The files are still readable in the review.
8. The row in the list says "Merged", the agent gets no more messages, and "New implementation…" starts the next one.
9. Run `git -C /tmp/octave-merge/shop log --oneline --graph` and `git -C /tmp/octave-merge/shop worktree list`. There is one new commit with your name on top of your own work, and one worktree.
10. Open the project settings from the menu of "Octave". Below the repository, click "Squashes and merges". Here are the way, the method, the branch and the removal of the worktree.

![Merge result](previews/m4d/05-merge-result.png)

More: [settings](previews/m4d/01-settings.png), [launch](previews/m4d/02-launch.png), [ready](previews/m4d/03-ready.png), [not committed](previews/m4d/04-uncommitted.png), [destination with edits](previews/m4d/06-destination-dirty.png), [smallest review](previews/m4d/07-smallest-window.png), [merged](previews/m4d/08-merged.png), [discussion](previews/m4d/09-discussion.png), [conflict](previews/m4d/10-conflict.png), [draft to resolve it](previews/m4d/11-resolution-draft.png), [first choice](previews/m4d/12-first-choice.png), [cleanup pending](previews/m4d/14-cleanup-pending.png), [in the discussion](previews/m4d/15-cleanup-pending-discussion.png), [smallest main window](previews/m4d/16-smallest-discussion.png).

## How it behaves

| | |
| --- | --- |
| First merge | Needs a choice between "Direct local merge" and "Manual". Manual has no merge button |
| Destination | Any local branch that does not belong to an implementation. A configured branch that is gone is named, and no other one takes its place |
| Older implementations | The branch they started from is suggested, and they still need the choice above |
| Squash | One commit on top of the destination, with the message from the dialog. The default for a new repository. One that was there before keeps all commits until its settings say otherwise |
| Message of a squash | The agent saves it at the end of a turn, with a tool. It is offered as long as the changes are the same, also after they were committed. For other changes, or with "Regenerate", one separate request writes it. The rules in the files of the repository come before its recent commits |
| Keep all commits | Fast-forward where possible. Otherwise one merge commit with two parents and your name |
| Destination checked out | Branch, index and files move together with `git merge --ff-only`. Any edit, new file or unfinished Git operation there stops it. An ignored file is never overwritten |
| Destination not checked out | Only the branch moves, and only from the commit that was shown |
| Never | Push, network, hooks, reset, stash, forced checkout, or deleting a branch |
| Commits | "Ask agent to commit" names the files on screen. It is refused when they have changed since |
| Conflicts | "Resolve in discussion" writes a draft. You send it. It allows the agent one merge into its own branch, and the review starts again |
| Double click, two windows, two implementations | One merge. The other approval is out of date and has to be given again |
| Octave ends during a merge | The next start asks Git. Done counts as merged, not done can be approved again, and anything unclear waits for you |
| After a merge | The discussion is read-only for the agent. The result stays readable from Git, also without the worktree |
| Cleanup | Stops for edits, new commits, running programs, and when the destination lost the work. The branch and the discussion always stay |
| Ignored files | Everything that Git ignores goes with the worktree for good, also a `.env` or a local database. Octave neither lists it nor asks. Changed on 28 December 2026: before, Octave kept a list of folders that can be made again and asked about all others |

## Tests

- `packages/core/test/completion/`: 26 tests with real, disposable repositories. They compare refs, parents, files, index, status, worktrees and stash. Three of them kill the process with SIGKILL: before Git, after Git, and before the cleanup.
- `packages/contracts/test/completion.test.ts`: what a window may ask for.
- `tests/scenarios/completion.spec.ts`: the whole way in the app, a conflict with a blocked cleanup and a crash, and the walkthrough.

## Live check

    pnpm live:completion --rehearse    # a script plays the agents
    pnpm live:completion               # uses your subscription, three messages for each agent

Ran on 26 December 2026, in a hidden Octave with a made-up repository. The last run of each agent passed every check, from the first commit to the merge and the removal of the worktree.

| Message | Claude Code, Haiku | Codex, gpt-6-luna, low |
| --- | --- | --- |
| A quick fix | 34,784 tokens, 7 s | 74,587 tokens, 14 s |
| "Ask agent to commit", with a debug log on the list and a file that appeared after the click | 40,564 tokens, 8 s. Committed the edit only, and named both files that it left out | 47,557 tokens, 10 s. The same |
| "Resolve in discussion" | 118,420 tokens, 20 s. One merge into its own branch, both changes kept | 120,101 tokens, 22 s. The same |

- Neither agent touched `main` or the folder of the person. No process stayed, and the worktree could be removed right after the agent had ended.
- All runs together used 2,343,490 tokens, all of them reported. Two earlier runs of Claude Code ended early: a rule of the script denied harmless commands, because it found words like "clean" in an `echo`. Claude Code stopped each time and said what was left to do.
- Once, Claude Code made a commit with the address of its own account instead of the one in Git, noticed it, and corrected it. Octave does not check the author of a commit.
- Once, Codex said that it had committed the resolved conflict, but it had not. Octave asks Git and not the agent, so it said that a merge is not finished in this checkout, and offered no merge. The cause was not found, and it did not happen again in the two runs after that.
- Not tried: large conflicts, and other models.

## What was fixed on the way

- Merge commits named Octave as the committer. `changeGit` dropped the variables of its caller, because it replaced them with its own.
- "Merge result" would have shown an error when a conflict appeared while it was open. The window kept a comparison that no longer existed.
- Claude Code committed a debug log. The message said both "commit only these files" and "leave out what does not belong", and it followed the first. The message now calls them the files that the person saw, and asks to look at each one first. Found by the live check.
- "Cleanup pending: a program works in this checkout" could appear when nobody was there. An open review keeps reading the checkout with Git, and the check counted these reads of Octave itself. They no longer count. Agents, terminals and any Git that they start still do. Found by repeating the scenarios on a busy computer.
- Codex refused to commit an edit that went beyond the first task. The message left it to the agent what belongs to the work. It now says that edits to code, tests and documents belong in the commit, whoever made them. Found by the live check.
- A discussion could stop following its end when its pane changed its size. The browser moves the text a little then, and Octave took that for a person who scrolls up. This was in main before.

## Limits

- The terminal of M4-C is not part of the app yet. When it is wired in, `Completions` has to ask the same terminal manager with `useOf` and `holdClosed` around the cleanup. Until then, any program in the worktree blocks the cleanup.
- Merge commits are not signed, also when your Git settings sign commits.
- Between the last check and the move by Git, some milliseconds remain in which another program could switch the branch of the destination folder.
- Two profiles of Octave do not share a lock. Git still refuses to move a branch from another commit than the expected one.
- Changed files in Git LFS block a merge into a folder that is checked out. Submodules get their new commit, but their folders are not updated.
- A merge that you make yourself outside of Octave does not complete the work here. The project memory does see it ([Memory D](Memory-D-results.md)).

## Bringing it into the installed app

Merging is not in the installed app before this branch is in main and the app was updated:

    cd ~/work/tools/octave
    git merge jean-claude/finish-merge-cleanup-recovery-flow-7RzN    # after a commit on that branch
    pnpm update:app

The database gets migration 17, after the one of Memory A. The one of Memory D comes later in the list.
