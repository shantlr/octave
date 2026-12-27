# Octave code quality audit

For guidance on new changes, see the [engineering principles and review checklist](engineering-principles.md). This audit records what we measured and why specific changes were made.

## Retrospective on recent fixes

All three reproductions now have permanent regression coverage. The [Quick Fix scenarios](../tests/scenarios/implementation.spec.ts) exercise real repositories in Electron without starting a launch. The [completion tests](../packages/core/test/completion/completion.test.ts) exercise the same ownership rule across settings, launch data and merge previews.

### 1. Preserve an explicit start branch

Renaming a selected branch and refocusing Quick Fix used to switch both fields to the current branch. Start remained enabled. The lookup fell back to defaults whenever it found no match, including when a deliberate choice disappeared.

[Branch selection](../apps/desktop/src/renderer/implementation/launch-branches.ts) now resolves the intended ref before looking it up. A missing choice blocks launch. [Tests](../apps/desktop/test/launch-branches.test.ts) cover both a destination that follows the start and an independently chosen destination.

### 2. Scope results to the current visit

After A → B → A, the first answer for A could enable Start while both new lookups were pending. Request ordering protected against late replies, but an already stored answer matched by repository ID alone.

[useBase](../apps/desktop/src/renderer/implementation/use-base.ts) now identifies each visit separately. Branch and setup edits follow the repository across visits. The available refs and commits must come from the current visit.

### 3. Scope branch ownership to a Git repository

An implementation in A blocked an ordinary branch with the same name in B. Both the renderer and core had flattened ownership into a global set of ref names.

[Core](../packages/core/src/implementations/store.ts) now queries branch refs by the [worktree repository identity](../packages/core/src/worktrees/worktrees.ts). Independent Git repositories can use the same name. Linked worktrees share refs and therefore share the restriction. Project settings and launch use the eligibility supplied by core. [Completion](../packages/core/src/completion/completions.ts) rechecks ownership when choosing a destination and examining a merge.

### Safeguards worth keeping

- [Submission retries](../apps/desktop/src/renderer/submissions.ts) keep one ID for the same pending message. The [late-answer tests](../apps/desktop/test/submissions.test.ts) explain why only that ID can be cleared.
- [Merge confirmation](../apps/desktop/src/renderer/completion/completion-rules.ts) protects the decision on screen. Core checks again before acting because Git can change after the preview. Keep both responsibilities.
- [Pane state](../apps/desktop/src/renderer/panes.ts) carries the file target with the file pane. Callers no longer need to synchronize separate values.

## Reassessment after the first refactors

The renderer now has one file over 350 lines, down from four. Across all production roots the count went from 20 to 17, while the code grew from 249 files and 32,841 lines to 268 files and 33,275 lines. Counts compare `cdf949e` with the working tree before the three follow-up fixes above. The strongest improvement is in App, where runtime import declarations fell from 39 to 27 and fewer decisions now live in the component itself.

| File and function | File lines before → after | Decisions in function before → after |
| --- | ---: | ---: |
| App | 570 → 460 | 59 → 20 |
| Review | 477 → 229 | 54 → 33 |
| Conversation | 684 → 147 | 16 → 17 |
| Agent session, ask | 657 → 545 | 34 → 21 |
| LaunchDialog | 260 → 152 | 61 → 27 |
| CompletionBar | 224 → 205 | 43 → 33 |

The source scan counts each if, ternary, logical expression (including nullish coalescing), loop, catch and non-default case once in its innermost function. This omits nested callbacks from their parent's score. Moving code can shift counts without simplifying behavior. Conversation is easier to navigate because reading and composing now have separate homes. Its coordinator still makes about as many decisions. Large protocol switches also score highly even when every case has a single clear job.

### Launch, completion and comments

1. [LaunchDialog](../apps/desktop/src/renderer/implementation/launch-dialog.tsx) held one setup command for all repositories. A [two-repository Electron test](../tests/scenarios/implementation.spec.ts) reproduced a setup draft following the user to another checkout. Drafts now use repository IDs. [Repository fields](../apps/desktop/src/renderer/implementation/launch-repository.tsx) share a single selection with the launch request. [Branch selection](../apps/desktop/src/renderer/implementation/launch-branches.ts) resolves the start and destination independently. A missing configured branch requires an explicit replacement. [Tests](../apps/desktop/test/launch-branches.test.ts) also reproduced a late error overwriting a newer successful lookup. The old guard only detected a repository switch or unmount. Each focus refresh now supersedes earlier requests.
2. [CompletionBar](../apps/desktop/src/renderer/completion/completion-bar.tsx) keeps the operation and double-click guard together. The [commit confirmation dialog](../apps/desktop/src/renderer/completion/commit-confirmation.tsx) handles the file list and mixed-edit warning. [Merge rules](../apps/desktop/src/renderer/completion/completion-rules.ts) bind confirmation to both the commit token and the cleanup terms. [Tests](../apps/desktop/test/completion-rules.test.ts) cover changed personal files, missing file information, manual delivery and stale confirmations.
3. [Comments](../apps/desktop/src/renderer/comments.tsx) went from 433 to 346 lines. [Passage layout](../apps/desktop/src/renderer/passage-layout.ts) positions the card and scrolls the passage into view for both comments and Ideas. Switching discussions used to unmount the only copy of an edit before a failed save could report its error. [Comment drafts](../apps/desktop/src/renderer/use-comment-draft.ts) now retain the passage and edited words per discussion in window memory until acceptance or dismissal. [Electron tests](../tests/scenarios/comments.spec.ts) delay the save and reject it before or after returning to the discussion. They cover retrying a new comment and cancelling an edit to an existing one. Closing or reloading the window still clears unsaved recovery data.

### Test cost

One focused comparison on the same machine ran the same 51 passing cases with one platform skip in 12.61 seconds before and 8.08 seconds after. The worktree contention test held a real SQLite lock until the assertion completed. Giving that second connection a zero timeout cut the case from 5.24 seconds to 24 milliseconds. Application connections retain the five-second timeout. The assertion now targets the records constructor directly.

Memory lifecycle tests build independent Git histories. Splitting review, merge evidence and history rewriting across workers reduced the longest memory file from 11.03 to 5.37 seconds. Summed case time rose to 13.97 seconds under concurrency. This improves elapsed time with available workers and leaves Git work to optimize if the suite is CPU constrained.

## Original audit at `cdf949e`

The findings and timings below describe the earlier baseline unless marked as implemented.

## Implementation update

The first four changes below are implemented. The findings describe the original snapshot. Links point to the current files.

- [The import test](../apps/desktop/test/renderer-imports.test.ts) builds the renderer in memory with the existing bundler and fails on circular runtime imports. It detected both original paths before the helper moved to [upsert.ts](../apps/desktop/src/renderer/upsert.ts).
- [Pane state](../apps/desktop/src/renderer/panes.ts) now stores the target with the file pane. [DiscussionPane](../apps/desktop/src/renderer/discussion-pane.tsx) renders the active pane. The conversation and pane share one React key so changing discussions replaces both together.
- [Conversation](../apps/desktop/src/renderer/conversation/conversation.tsx) composes the header, message thread and composer. The thread and composer share [activity](../apps/desktop/src/renderer/conversation/activity.ts). Scrolling and reading positions live in their own hook.
- [Review](../apps/desktop/src/renderer/review/review-app.tsx) composes the pane. [Navigation](../apps/desktop/src/renderer/review/use-review-navigation.ts) saves notes before leaving a file and handles jumps from the discussion. [File rows](../apps/desktop/src/renderer/review/review-files.ts) resolve renamed paths for both counts and jumps. [OpenFile](../apps/desktop/src/renderer/review/open-file.tsx) renders the version being read.

## Scope and evidence

I counted tracked TypeScript files, including declarations, under the five production source roots and inspected selected flows across them. Counts use physical lines including comments and whitespace. I scanned relative static value imports for cycles and checked the two paths below by hand. This scan excludes package aliases, dynamic imports and type-only declarations. I also reviewed selected tests and test tooling. This was a static review, with no runtime or performance measurements.

| Area | Files | Lines | Files over 350 lines |
| --- | ---: | ---: | ---: |
| Desktop renderer | 99 | 11,280 | 4 |
| Electron main | 17 | 1,745 | 2 |
| Preload and desktop core host | 6 | 408 | 0 |
| Core | 86 | 13,877 | 9 |
| Agent adapter | 24 | 2,565 | 2 |
| Contracts | 17 | 2,966 | 3 |
| Total | 249 | 32,841 | 20 |

The largest file is [Core](../packages/core/src/core.ts) at 1,003 lines. The largest React file is [Conversation](../apps/desktop/src/renderer/conversation/conversation.tsx) at 684. Their sizes suggest where to read. The order below reflects how much a change would simplify and how easily we can verify it.

## First four changes

### 1. Break two circular imports

```text
workspace-state.ts ──► ideas/ideas-state.ts ───┐
        │                                     │
        └────────────► studio/studio-state.ts ─┤
        ▲                                     │
        └────────────── upsert ───────────────┘
```

[Workspace state](../apps/desktop/src/renderer/workspace-state.ts#L155) delegates events to [Ideas](../apps/desktop/src/renderer/ideas/ideas-state.ts#L2) and [Studio](../apps/desktop/src/renderer/studio/studio-state.ts#L2). Both import an array update helper from their caller. The functions call it later, so the cycle alone does not establish a startup bug.

Move `upsert` to a dependency-free renderer module. Import it directly from all three reducers. Check insertion order, replacement by ID and unchanged items through the reducers. Run the existing [workspace tests](../apps/desktop/test/workspace-state.test.ts) and Ideas and Studio scenarios. Add a cycle check using TypeScript's parser and module resolution for local renderer value imports and re-exports. Report the full cycle on failure. Include fixtures for a cycle and a type-only back reference.

### 2. Make one place responsible for opening a pane

[App](../apps/desktop/src/renderer/app.tsx#L163) holds file paths by discussion and a single pending review jump. [Studio's pane hook](../apps/desktop/src/renderer/panes.ts) holds just the pane name for each discussion. Opening a file requires two updates. Rendering uses `fileTargets[discussion.id]!` because the type cannot guarantee a path. The app also repeats the discussion visibility condition and narrow-window controls across several branches.

```text
App
 ├─ navigation and dialogs
 └─ selected discussion
     ├─ conversation
     └─ active pane, remembered per discussion
         ├─ file       requires a path
         ├─ review     accepts a one-time jump
         ├─ ideas
         ├─ knowledge
         └─ studio
```

Move the pane hook out of Studio. Require a path on the file variant and render the selected pane in one switch. Keep width at window scope. Preserve the current single pending review jump until its replacement and consumption rules are covered. Storing one jump per discussion could replay an obsolete request. Preserve which panes show the narrow-window button.

Before changing state, open different files in two discussions, switch back, replace one pane, and reopen Review after consuming a comment jump. Assert file identity, focus and absence of a second jump. Extend [conversation](../tests/scenarios/conversation.spec.ts#L419), [studio](../tests/scenarios/studio.spec.ts#L186) and [review](../tests/scenarios/review.spec.ts) coverage where needed.

### 3. Separate reading a thread from sending a message

[Conversation](../apps/desktop/src/renderer/conversation/use-thread-scroll.ts) contains a mostly self-contained scroll hook. Its reading position depends on run IDs, indexes and CSS selectors for bubbles, Markdown blocks and permissions. Moving markup without these details can make the viewport jump.

Move the hook first, keeping the per-discussion reading positions alive across unmounts. Run the [streaming and pagination scenarios](../tests/scenarios/conversation.spec.ts#L156) and [older history scenario](../tests/scenarios/workspace.spec.ts#L276) before changing markup. Then group entry, permission and run rendering in a thread component. Keep composer submission behavior unchanged in this pass. Keep the textarea ref accessible to comment and edit actions that restore focus.

The larger payoff comes from moving feature-specific actions out of the [App call site](../apps/desktop/src/renderer/app.tsx#L254). Group controls that change together, such as implementation scope, drop and continue. A wrapper that forwards every existing prop leaves the same maintenance cost.

### 4. Separate review navigation from file presentation

[Review](../apps/desktop/src/renderer/review/review-app.tsx#L90) chooses launch or merge result, maps renamed files, saves notes before navigation and handles external jumps. Extract the file list calculation first. Test renamed paths, original-side comments, comment-only rows and empty results. Keep the selected file visible when its diff disappears. Then isolate the navigation actions. A failed note save must still prevent a change of file, repository or source. Preserve the keyboard shortcut's focus and typing exclusions. Use the review and completion scenarios.

## Cross-package findings

### Message retries

```text
New discussion ─┐
Ideas ──────────┼─► submit  ─┐
Composer ───────┴─► steer   ─┴─► core checks both runs and steers
                                     │
                                     └─► one accepted submission
```

New discussion, Ideas and Composer use [sendDraft](../apps/desktop/src/renderer/submissions.ts). A lost reply or temporary refusal keeps the same ID across a discussion switch. Acceptance or conflict clears only the matching ID, so a late reply cannot erase a newer draft’s retry state. An explicit “Send again” on a finished run starts a separate request.

[Core](../packages/core/src/core.ts#L564) checks runs first for both commands. When a follow-up has the same ID as a steer, the retry belongs to the follow-up run. [Steering](../packages/core/src/steering.ts#L116) still handles edited and discarded messages. The [renderer tests](../apps/desktop/test/submissions.test.ts), [cross-command tests](../packages/core/test/steering.test.ts) and [discussion switch scenario](../tests/scenarios/workspace.spec.ts) cover these boundaries.

### Other boundaries

| Area | Evidence and recommendation | Verification for a future change |
| --- | --- | --- |
| Persistence | [Store](../packages/core/src/store.ts#L56) already composes feature stores on one SQLite connection. Usage and pricing queries at lines 351–386 are a candidate for the same pattern. Keep transaction ownership and migrations centralized. | Store, pricing and usage tests, usage scenario |
| Memory | [Reconciler](../packages/core/src/memory/capture/reconciler.ts#L335) builds records to measure a window and builds them again to render it. Prepare each selected record once. Preserve ordering, truncation and the stop at a delivery recorded while reporting was off. | Reconcile tests, memory scenario and live memory test. Compare prompt text before and after. |
| Contracts and IPC | [Contracts](../packages/contracts/src/index.ts#L201) defines commands, results, bridge methods and parsing. [Preload](../apps/desktop/src/preload/preload.ts#L21) constructs payloads. [Main](../apps/desktop/src/main/main.ts#L285) verifies the sender and parses input. Keep runtime checks here. When changing a command family, colocate its types and parser as Review already does. | Command acceptance and rejection tests, corresponding desktop scenario |
| Desktop main | [Window lifecycle](../apps/desktop/src/main/main.ts#L46) shares a function with export and file dialogs. Move the export operations together when they next change. Keep quit coordination with the window and core lifecycle. | Handoff folder tests, handoff and lifecycle scenarios |
| Agent adapter | [Session](../packages/agent-acp/src/session.ts) keeps prompt acknowledgement separate from active work. The first stop sets the reason and deadline. [SessionPermissions](../packages/agent-acp/src/session-permissions.ts) tracks open questions and checks which requests are eligible for approval. A turn may end while the connection still awaits a delivery verdict. | Adapter, replay and steering tests, steering scenario, live desktop and steering |
| Git and completion | [Worktrees](../packages/core/src/worktrees/worktrees.ts#L776) repeats the checkout error subset from [errors](../packages/core/src/worktrees/errors.ts#L20). Define that union once. Leave writer ownership, [implementation recovery](../packages/core/src/implementations/implementations.ts#L531) and [merge recovery](../packages/core/src/completion/completions.ts#L433) together with their current lifecycle owners. | Worktree, implementation recovery and completion suites, including interrupted cleanup |

## Verification and safeguards

For each change, run the relevant existing behavior tests before editing, add coverage for any missing case, and repeat after editing. Follow [agent testing](agent-testing.md) and repository instructions for typecheck, the full suite, affected Electron scenarios and relevant live tests. Changes to sending or continuing sessions require live desktop coverage. Repeat `--scenario` to share one Electron build across scenarios.

Start automated enforcement with the observed import cycles. Keep file size informational. A hard threshold would flag both a cohesive protocol definition and a page coordinating several unrelated workflows. Defer a custom refactoring skill until repeated reviews show which decisions still require judgment.

### Where verification time goes

One macOS run with four workers took 72.8 seconds with no lock wait. The tests used 282.8 seconds summed across workers. Worktree tests used 62.3 of those seconds, terminal tests 42.8 and agent launch tests 36.4. Together they accounted for half of test time. To compare runs, use `pnpm test --maxWorkers=4 --reporter=default --reporter=json --outputFile.json=/tmp/octave-timings.json` and sum the assertion durations by repository-relative path. Report lock wait separately.

- Run focused tests and affected Electron scenarios while iterating. Run the full suite once after the last edit, then the relevant live checks. Diagnose failures in isolation before repeating the full suite.
- Use `pnpm test:fast` for logic and local storage checks. `pnpm test:integration` runs the remaining files. The [shared lock](../tools/test-lock.ts) still protects full and integration runs across worktrees.
- The [terminal permission test](../apps/desktop/test/terminal/terminal-review.test.ts) advances the test clock when the simulated process refuses a liveness check. It verifies both rounds of shutdown signals and the final real cleanup. Production grace periods stay unchanged. Hidden terminal tests now check files written by the shell before reopening the view.
- The [interrupted cleanup tests](../packages/core/test/worktrees/interrupted-cleanup.test.ts) pause the move and remove commands independently. Each test checks that recovery reports a busy repository while the command survives its worker, then releases the command and verifies that the new checkout is safe.
