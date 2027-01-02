# Octave's first working discussion

Proposal for starting development while the [workspace study](studio.html) continues. The [notebook](../BRAINSTORM.md) records the wider product direction.

## First milestone

Use Octave to discuss its own sidebar over two days. Open a second discussion about diagnostics while the first agent is responding. Quit, reopen and keep working. Export a short brief for another agent. No repository checkout, worktree or design approval is required to think.

The full MVP adds standalone mockups, element comments, pinned approvals and a portable design package. The first milestone makes the conversation underneath all of that reliable.

See the [local architecture proposal](architecture.md) for the agreed stack, process ownership and the first integration checkpoint. The [domain proposal](domain.md) describes the shared fixture and project boundaries.

## A discussion outlives an agent session

    Octave project
      ├── Shared facts and decisions, each with a source
      ├── Discussion A · Sidebar
      │     ├── Draft, transcript and linked designs
      │     ├── Claude session · interrupted
      │     └── Codex session · continued from a brief
      └── Discussion B · Diagnostics
            └── Independent draft, transcript and requests

A discussion is the place the user returns to. An agent session is one way of working there. A run is a single submitted request and its progress. Selecting a different discussion changes the view only. An agent response always goes to the discussion that started the run.

For a new discussion, include relevant project decisions automatically with links back to their sources. Keep exploratory statements local until accepted. For example, “use Grid” can travel across discussions. “Try a dark header” remains an experiment. A design approval alone says nothing about a merge. Start with explicit decisions and automatic reuse. Test automatic extraction separately against false positives.

## Small initial architecture

    Desktop window                 Isolated test driver
            |                               |
     Validated bridge                       |
            +-------------------------------+
                            |
                 Local Octave core
              ├── Workspace store
              ├── Agent connection
              └── Brief export

Desktop first and independent test instances are agreed requirements. The desktop app uses Electron, TypeScript and React. A utility process is proposed for the modular core. Each worktree has a private development profile. Each automated run gets a fresh profile. Verify two instances can run together before integrating live agents. See the [isolation and restart scenario](architecture.md#first-acceptance-test).

Start with these operations. The exact wire format can change.

| Operation | Observable guarantee |
| --- | --- |
| Open discussion and load a page of history | Works with no connected agent. Reading never starts a run. |
| Save draft for a discussion | A delayed save from A cannot change B. |
| Submit a message with a client request ID | Retrying the same submission returns the existing run. Clear the matching draft only after durable acceptance. |
| Follow a run or cancel it | Updates carry discussion and run IDs. Background activity never changes focus. |
| Answer a pending request | Bind to the exact run and request. Reject stale or duplicate answers. Never replay a grant. |
| Record a decision and export a brief | Preserve the source and rationale. Exclude unrelated chat, drafts and private traces. |

Persist enough to read completed turns and identify interrupted ones. Keep transport traces bounded. Avoid duplicating a complete transcript at each streamed update. After restart, show interrupted work honestly and let the user resume explicitly. Native continuation and a fresh session with a brief are separate paths.

## Work that can proceed together

| Track | First deliverable | Can start with |
| --- | --- | --- |
| Local workspace and UI | Two real discussions, editable drafts, paged history and restart recovery | Scripted agent and the existing Grid reference |
| Agent connection | One real ACP round trip, cancellation, permission request and disconnect with timing and storage measurements | A small command-line driver independent of the UI |
| Verification | Isolated test workspace, deterministic delayed replies and a local failure report with trace IDs | The scenario below and the same scripted agent |
| Product exploration | Compare a busy sidebar and an approved design with later drafts | Existing HTML prototype, kept independent of application code |

Start by agreeing on discussion, run and request identity plus the example scenario. Keep the first three tracks in the same repository. Connect the real adapter to the simplest working discussion as soon as it can stream text. Try the second provider against the same scenario before generalizing the adapter.

## First integration test

1. Open Sidebar and Diagnostics. Leave a private draft in Sidebar.
2. Submit a request in Diagnostics. Return to Sidebar while the reply streams.
3. Interrupt the connection after a permission request. Replay the last update twice.
4. Verify one pending request, unchanged focus and draft, and no automatic permission grant.
5. Restart the application with the agent offline. Read both discussions and verify interrupted status. Attempt to answer the expired request and verify that nothing runs.
6. Record the Grid decision and export the Sidebar brief. Check that the private draft, Diagnostics conversation and traces are absent.

Capture time to first readable page, bytes written and stored per run, and duplicate events. Run this with fixtures on each change. Recheck adapter behavior with real agents before relying on resume or permission handling.

## The changes of each implementation turn

Core captures the checkout as a Git tree before the agent of an implementation starts and after it ended, whether or not a window is open. The capture works with a private copy of the index, so the index, the branches and the files of the checkout stay as they are. Two refs below `refs/octave/turns/` in the repository hold on to both trees. Review compares them with each other, and while the agent works, the first one with the files on disk.

- A turn has its net changes. An edit that was undone before the end is in no list and no count. An edit of the person during a turn counts as part of it, one between two turns belongs to neither. Files that Git ignores are left out.
- A merge by Octave or closing the discussion releases all turns of that implementation, in the same transaction. Their refs are deleted right after that, or at the next start. A merge by hand is not noticed, so there the turns stay until the discussion is closed.
- A capture that fails is recorded as `turn.capture-failed`. The agent works on, and its reply says that the changes could not be captured.

## Briefs and their progress

Every brief of a discussion is an outcome in its plan, with an ID that stays while it is edited. `plan.current` names the one in `brief/brief.md`. A launch ends a brief: it can no longer change, and later words begin another one with its own ID. An earlier approval can still start from the history. Its brief goes back to that text, and what was written since becomes a brief of its own. A brief that took the place of others needs a new approval first.

- Discussions from before this rule have one text and approvals beside it. Core converts them when they are opened, in one transaction, and not at the start. Each launched approval becomes a brief of its own, and the current text becomes the draft. A conversion that fails leaves the discussion as it was and is recorded as `brief.convert-failed`. The pane then shows the old text and offers another try.
- A brief is done once its implementation has merged. An experiment is done once its findings were submitted. Each brief counts once, however many tries it took, and closing or reopening a session changes nothing.
- The sidebar needs no discussion contents for its count. The workspace has an outline for each discussion: the ID, title, type and approvals of its briefs. An outline that cannot be read is `null`, which shows a dash and never a zero.

## The shared branch of a plan

The plan holds what is intended: the name of the branch, and whether the person confirmed it. Saving it changes nothing in Git. `feature_branches` holds what happened: the branch, and the last attempt to bring it into `main`.

- The first Handoff creates the branch from `main`, inside of the launch. A cancelled dialog or a refused launch leaves none. A branch that has the name already is never moved. The person can choose it instead.
- Until the final merge, each brief starts from the shared branch and merges into it. After it, the remaining briefs start from `main`.
- The final merge always keeps the commits, with a fast-forward or a merge commit, whatever the repository uses for a single implementation. After a squash, `main` would not contain the commits that later briefs build on.
- It needs one merged brief and no implementation that is still open. Drafts do not block it, but the person confirms them by name, and a draft that came in the meantime asks again.
- While the Brief pane is open, Core compares the branch with `main`. Conflicts are saved like a refused merge, and go away when Git no longer finds them.
- "Ask agent to resolve" starts an implementation from the shared branch and back to it. Its goal names the commit of `main` and has the merged briefs. Only one is open at a time, and it is no brief of the plan. Its merge never squashes, because the shared branch would lose its link to `main` and the same conflicts would come back. On a runner, the commit of `main` is sent before anything runs in the checkout.
- A merge that Git refuses stays pending with its reason. The commit is recorded before `main` moves, so after a crash the next start can tell whether it did.

## Background cleanup

Half a minute after the start and then every six hours, Core compresses closed discussions and deletes merged branches and dropped implementations, as long as no agent works. The Storage settings choose how long closed discussions and merged branches wait, and a project can override both. "Clean up now" does the same at once, with the same waiting times.

- The cleanup starts from the recorded merges, never from branch names. Branches from elsewhere, remote branches and branches that were merged outside Octave stay.
- A branch goes only when its worktree is gone, it has not moved since the merge, and the destination still contains the commit that the merge created. The commits of the branch itself may be missing there, as after a squash.
- A branch also stays while a rebase or bisect uses it, or while an implementation without a checkout is to start from it. What cannot be read counts as a reason to keep it.
- A dropped implementation goes with its worktree and its branch, once its own discussion has been closed for as long as merged branches wait. Unmerged commits and uncommitted files go too, and Octave keeps no copy. The Storage settings can leave dropped implementations out.
- Right before each of the two steps, Core checks again that the discussion is closed and the work is dropped. Whoever comes back in between keeps the branch, and can make the worktree again.
- A dropped worktree stays while a program works in it, while somebody has locked it, or when the folder is not the one that Octave made. Its branch stays while it is checked out elsewhere, or while other open work or a plan uses it. The next cleanup tries again.
- The checkout is set aside before it is deleted, so an interrupted deletion never looks like a usable worktree. The record ends as `discarded`, so a later branch of the same name is left alone.
- "Make it again" brings the worktree back, with its branch at the merged commit. It fails with a clear message when Git no longer has that commit.

Checkouts on runners follow the same waiting times. This part runs beside the rest, with one queue for each runner and storage folder, so a runner that is away holds up nothing here.

- A merged worktree goes with its ignored files. New commits and other uncommitted changes keep it.
- A dropped implementation goes with its worktree and branch, under the same conditions as here.
- The checkout of a closed discussion goes when the discussion is compressed. The worker compares its brief and Studio files with those that arrived here last. After a cut-off turn they differ, and Core fetches them first.
- A follow-up in a reopened discussion makes the checkout again at its original commit, with the current brief and Studio files.
- The worker keeps a checkout while a run, terminal or other program uses it, and when it cannot tell.
- A runner that did not answer is asked again every five minutes. The worker records each deletion before it starts, so repeating a request finishes it and never fails.
- Until an answer has arrived, Core treats the checkout as unsure. An empty one then gets the files from here, and never counts as files that somebody has deleted.

## Later milestones

1. Use real discussions to generate a standalone design, comment on an element and approve a specific revision. Continue exploring while the exported brief and assets remain pinned.
2. Let a fresh coding agent implement a small Octave change from that package. Record where context was missing.
3. Introduce automatic dispatch, worktrees, multi-repository coordination and remote runners once the manual handoff is trustworthy.
