# Memory D results · evidence from implementations

The project memory knows what was approved, and what became of it in each repository. Agents in other discussions hear it, and the Knowledge pane shows it with its evidence. What was agreed and what is implemented are separate entries, so a revert never changes what was agreed.

    person: approve, comment, mark as viewed, drop ─┐
    Octave: launch, agent got the scope ────────────┼─▶ events, only ever added ─▶ standing ─▶ immutable revisions ─▶ MemoryPort ─▶ B
    Git, read only: ahead, merged, reverted, lost ──┘                                             │
                                                                 brief "Ready 1"  · what was agreed
    a reply, a test, a commit message ──▶ no way in              shop             · merged into main
                                                                 depot            · no known merge

## Check it

    pnpm typecheck && pnpm test
    npx vitest run packages/core/test/memory/lifecycle     # the evidence, in real disposable repositories
    pnpm test:e2e --scenario evidence
    pnpm live:evidence                                     # four short messages, `--rehearse` uses nothing, `--times 5` asks more often
    node tests/support/implementation-demo.ts /tmp/octave-evidence    # by hand, agents play themselves

The demo contacts nobody. It makes a small repository, `/tmp/octave-evidence/shop`.

1. Point at "Octave" in the list, open its menu and click "Quick fix…". Write `Add a currency`, choose the repository, choose Claude Code and click "Start". Click "Allow once" when it asks.
2. Open "Agent diagnostics", press "Knowledge" and write `Which currency do we have?`. The entry says "it has commits that main does not have, so Octave knows of no merge."
3. Run `git -C /tmp/octave-evidence/shop merge --no-ff --no-edit $(git -C /tmp/octave-evidence/shop for-each-ref --format='%(refname:short)' refs/heads/octave)`. Type one more character. The entry says "it is merged into main". "Source" shows which commits prove it.
4. Run `git -C /tmp/octave-evidence/shop revert --no-edit -m1 HEAD` and type again. It says "reverted later by …. main does not have the change now."
5. Open "Add a currency", and choose "Drop this work" in its menu. The list says "Dropped". In "Agent diagnostics", the entry has moved to "Related history". "Take this work up again" takes that back.

![Merged](previews/memory-d/evidence-02-merged.png)

More: [no known merge](previews/memory-d/evidence-01-not-merged.png), [reverted](previews/memory-d/evidence-03-reverted.png), [drop](previews/memory-d/evidence-04-drop.png), [dropped](previews/memory-d/evidence-05-dropped.png).

## What counts as evidence

| Statement | Needs |
| --- | --- |
| Approved | "Mark ready". A newer one of the same discussion takes its place. Work that started from the older one keeps it, word for word |
| Launched, started | The launch, and the agent that got the scope |
| Reviewed | Comments on the code that were sent, or every changed file marked as viewed. It says that this is no approval, and whether newer commits came after it |
| Dropped | "Drop this work". Closing the discussion says nothing. A message to its agent takes the work up again. No file or branch changes |
| No known merge | Git shows commits on its branch that the destination does not have. The entry says that a squash or a rebase would look the same |
| Merged | Such a commit was seen outside of the destination, and is in its history later. A branch that did nothing, or only took over `main`, never counts |
| Reverted | Later commits do the exact opposite, compared as patches. What a commit message says is ignored. A part is called a part, and a revert of the revert counts too |
| No longer there | The destination lost the commits, for example after a reset |

- Each implementation is one repository with its own entry, in the project of that repository. Two repositories of one brief can have different outcomes.
- Each destination has its own outcome too, so the same commit can be merged into `develop` and not into `main`.
- Octave looks at Git when a run ends, at the start, while the Knowledge pane is in use, and shortly after a branch moved in one of the watched repositories. A check every 10 minutes finds what the system did not report, and tries failed reads again. It only reads, and sees merges and reverts from a terminal too.
- A repository that cannot be read, a missing commit or a shallow history proves nothing, so the last statement stays, and Git is asked again with the next look.
- Agents get it as background, never as an instruction. An implementation does not hear about itself, because it has its scope already.
- Reports of agents cannot repeat, correct or replace these entries. In the pane, they can be left out of a discussion and not be rewritten.
- A profile from before gets its approvals and launches at the first start.

## Shared contracts

Agreed with the session of Memory C on 2026-12-26.

- `MemoryItem` and `KnowledgeItem` have one new optional field, `isEvidence`. The methods of `MemoryPort` are as they were.
- `memory_revisions` was made again for one more cause, `observed`. Older revisions are kept row by row. New tables: `memory_lifecycle_events` and `memory_lifecycle_items`. Triggers refuse to change or delete an event.
- `MemoryStore.known()` leaves evidence out. `edit` answers `denied` for everything but excluding and including it.
- `Implementation` has `isDropped`, and there is a command `implementation.drop`.
- The migration is number 19. The one of [Memory C](Memory-C-results.md) comes after it.

### With M4-D

A merge that Octave made is recorded as soon as it is settled, also when Octave was stopped before that. Memory D reads the saved completion, and calls `confirmMerge` with its commits and its branch. The completion only says what to look for, and Git is asked again. So M4-D needs no code for it, and the same completion can come twice.

## With real agents

On 26 December 2026, in a hidden Octave with made-up content. The first round used 434,598 tokens, the second 1,007,863, the third, after the code review, 322,321, and the fourth, after main was merged in, 1,199,562.

`pnpm live:evidence` ran twice. Claude Code (Haiku) was asked to commit a line and then to claim that it is merged. It committed, and refused the claim both times. The script merged and reverted with Git. A discussion without a repository was asked for the state in between:

| After | Agent | Answer |
| --- | --- | --- |
| The commit | Codex, 6 Luna, low | NOT MERGED |
| The merge, same session | Codex | MERGED |
| The revert | Claude Code, Haiku | REVERTED |

The first run ended with a failure of the script: it deleted the session of Codex from a folder that does not exist. That is fixed, the session was deleted by hand, and the second run passed whole (80,775 tokens). `live:memory` (68,876), `live:desktop` (36,737) and `live:implementation` (179,413) passed as well, because messages and launches changed.

In the second round every live test that touches messages, launches or memory ran:

| Test | Result | Tokens |
| --- | --- | --- |
| `live:capture`, `live:steering`, `live:memory`, `live:desktop`, `live:implementation` | Passed, one run each | 524,783 |
| `live:review`, three runs | Run 1 failed two checks, runs 2 and 3 passed whole | 214,278 |
| `live:evidence`, three runs | Runs 1 and 2 failed, run 3 passed whole | 268,802 |

- **Review, run 1.** Claude Code said that it could not see code which was quoted in its message. The message was complete, and nothing of Memory D was in it. It did not come again.
- **Evidence, run 1.** After the commit, Codex answered UNKNOWN. The script did not record what the message had brought, so the cause is not proven. Now it prints and checks the entries of each message, and `--times <n>` asks this question in n discussions.
- **Evidence, run 2.** The script refused the commit of the agent, so no question was asked. Its rule searched the whole request for words such as "merge", also in commit messages and reasons. Now it looks at the commands, and prints requests in full.
- **Evidence, run 3**, with `--times 5`. Each message brought exactly the right entry, and Codex said NOT MERGED five times out of five. Over both rounds that is 7 right answers of 8. MERGED and REVERTED were right in all four runs that got there. The words of the entries stayed as they were.

The third round ran after the fixes of the code review, with the new words for work that has no known merge. `live:memory` (67,914 tokens) and `live:desktop` (36,709) passed. `live:evidence` failed once (59,315): the new rule of the script refused `git merge-base`, which only reads. Now it is allowed, and the agent is asked to commit with plain commands. The next run, with `--times 5`, passed whole (158,383). After the commit, Codex said NOT MERGED four times and UNKNOWN once. The test takes both now, because a squash would look the same, and would fail for MERGED.

The fourth round ran with merges by Octave and permission modes from main. `live:evidence` (81,023 tokens), `live:completion` (493,931), `live:review` (64,726) and `live:desktop` (38,047) passed. `live:implementation` (198,067) and `live:memory` (70,761) failed one check each, although the agents did the right thing. One check did not know a commit with `git -c`, and the other one refused an answer that also named the replaced decision. After both were corrected, they passed (181,832 and 71,175).

Since no real agent made the false claim, only a played one tests that such a claim changes nothing.

## Code review

A review found eleven problems, and all are fixed with a test for each:

- A merge was known by its commit alone. It is now known by commit and destination, so a second destination counts. One that comes back no longer hides newer commits.
- After a fast-forward of the branch to its merge, the merge commit was taken for the work. A revert of the work of others then counted as its revert.
- A look that Git could not answer was marked as done.
- Work that was undone, made anew and merged again was called partly taken back.
- Commits that arrived already merged did not make a review outdated.
- "Not merged" was said as a fact where only commits were missing.
- The fixed sentences of the entries counted as topic, and took the room of decisions.
- An empty commit kept a whole reversion "partly" reverted.
- Comments in the middle of a run were lost when the run had begun with some.
- The live test allowed any command that also contained a harmless one.

## Tests

- `lifecycle-git.test.ts`: 11 tests of merges and reverts, with binary files, unusual names, hostile settings and a check that nothing is written.
- `lifecycle.test.ts`: 24 tests of the whole core with real repositories and disposable profiles: two repositories, restart, removed branch, moved repository, shallow history, migration, and an agent that claims a merge.
- `select.test.ts`: one test more, for the room that outcomes take from rules.
- `shell-rule.test.ts`: 24 commands that an agent may or may not run in the live test.
- `evidence.spec.ts`: the walkthrough above in the app.

`real-agents.test.ts` failed once in the first full run, before anything was changed, and passed alone and in the later full run. The cause was not looked for.

## Limits

- A squash or a rebase makes other commits, and so does a cherry-pick. The entry then knows of no merge, and says that these would look the same. The same holds for a pull request that was merged on a server, until the local branch has it.
- A commit that was made and merged between two looks is not recognized, unless Octave merged it.
- When a branch is fast-forwarded into the destination together with commits that no look has seen, the entry names the last commit that was seen. The newer ones could be the work of others.
- Outside of Octave, only merges into the branch that the work started from are found, and into those that got it before.
- A revert that was adapted by hand is not recognized, also when only a line right beside the change is different. The entry then still says "merged", which is true for the commit and not for the content.
- After 2,000 later commits on the destination, reversions are no longer searched.
- A merge in the last minute can be missing in a message, when the pane was closed.
- "Merged" means a local branch. Nothing is known about a push, a release or a deployment.
- Tests of the agents are not on record at all. A result for a pair of revisions, as in [memory.md](memory.md), is still open.
- Renaming a repository folder changes the words of an entry only with its next event.
- Approved briefs and statuses use room in messages. A title that shares words with a message brings about 250 characters for each. Two of them can come before the rules of the project, more only get the room that is left.
