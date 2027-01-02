# Engineering principles

Use these questions when changing Octave. The [architecture](architecture.md) describes the process boundaries. The [code quality audit](code-quality-audit.md) records the refactors that informed this guidance.

## What made the bug possible?

Start with the observed failure. Trace it back to the earliest point where the system allowed something that should never happen. State the rule in plain language, then look for every path that relies on it. If the evidence is incomplete, say what is still unknown and gather evidence before choosing a fix.

For example, a setup command typed for one repository must never run in another. Quick Fix once held a single draft for the entire dialog. Clearing the field on a repository click would lose the first draft and depend on every way of changing repositories remembering to clear it.

```text
One shared draft                  Drafts keyed by repository
In A → type "echo A"              In A → type "echo A"
In B → see "echo A"               In B → see B’s own setup
In B → type "echo B"              In B → type "echo B"
Back in A → see "echo B"          Back in A → see "echo A"
```

The [dialog](../apps/desktop/src/renderer/implementation/launch-dialog.tsx) now looks up edits by repository ID. The [regression test](../tests/scenarios/implementation.spec.ts) switches both ways and checks that each draft returns intact.

A local fix is enough when one implementation violates a sound design. Repeated guards, duplicated cleanup and comments telling every caller to follow the same sequence are signs to reconsider the design. Put the guarantee where all callers share it. For example, the core can reject a duplicate operation even if a caller bypasses the button that normally starts it.

## What belongs together?

Let a page compose features and coordinate what they share. When two parts change for different reasons, look for a boundary you can name and test. A long list of protocol cases can be cohesive. A short dialog can mix several independent decisions. File length and branch counts help locate code worth reading. They are poor pass or fail criteria.

For example, the launch dialog uses the same branch selection for display and submission.

```text
launchBranches          resolves defaults and eligible destinations
       ↓
useLaunchRepository     owns the selection
       ├──→ LaunchRepositoryFields   displays the choices
       └──→ LaunchDialog             submits the launch request
```

The New discussion dialog uses the same hook. Its [inline setup](../apps/desktop/src/renderer/implementation/inline-setup.tsx) shows only the choices that need attention beside the goal.

Keep decisions that depend only on inputs in [plain functions](../apps/desktop/src/renderer/implementation/launch-branches.ts). Use a hook for state and effects that share a lifetime. Extract a component when it owns a recognizable piece of the interface. If an extraction just forwards arguments and leaves the same decisions in the caller, keep the code together.

## Who owns the state, and for how long?

Identify the smallest owner that survives every transition the user expects. Store related values together so invalid combinations are hard to represent.

| State | Owner and lifetime |
| --- | --- |
| [File pane](../apps/desktop/src/renderer/panes.ts) | The discussion owns its active pane. Only a file pane carries a file target, and the file that was picked in the folder of that target. |
| [File tree](../apps/desktop/src/renderer/file-tree/file-tree.tsx) | The tree keeps which folders are open, and each pane keeps which file is selected. Review knows all files at once. The file pane reads a folder when somebody opens it. |
| [Where a path leads](../packages/core/src/review/places.ts) | The core looks it up when somebody points at the path or clicks it, and again before Finder comes up. A runner is only asked once somebody opens the path. Nothing about it is stored. |
| [Downloads](../apps/desktop/src/renderer/downloads.ts) | The window keeps each one by its file, so the button finds it again after another file or pane was open. The main process refuses a second one of the same file, also after the window loads again. |
| [Right pane](../apps/desktop/src/renderer/right-pane.tsx) | Every pane beside a discussion uses it. It alone decides width, motion and whether the pane stands beside the discussion or over it. The sidebar and the message field stay where they are. |
| [Closing a pane](../apps/desktop/src/renderer/pane-dismissal.ts) | `usePaneDismissal` has the only Escape listener for the panes beside a conversation. It closes the pane with the keyboard, and otherwise the one that was opened last. `RightPane` brings it along. The experiment pane, which can stand beside another pane, calls it itself. |
| [Linked session](../apps/desktop/src/renderer/linked-session/linked-session.tsx) | The discussion keeps which session its pane shows. The messages belong to the transcript on screen, which reads them in batches and goes away with a switch or a close, so a late answer has nowhere to go. |
| [Recent sessions](../packages/core/src/recent-sessions.ts) | The core ranks sessions by what the person last wrote, sent or answered, and keeps the row of each one. A newcomer takes the row of the one that leaves. The window adds other sessions that wait, and keeps whether the list is folded. |
| [Pane width](../apps/desktop/src/renderer/resize-handle.tsx) | The pane that has the width keeps it in a ref. `ResizeHandle` changes it, shows it and saves it, so a drag renders only the handle. In the [experiment pane](../apps/desktop/src/renderer/implementation/experiment.tsx), the styles fit it to the window, so only a width that somebody chose is saved. |
| [Setup command](../apps/desktop/src/renderer/implementation/launch-dialog.tsx) | The open dialog keeps edits by repository. Switching back restores the edit, including an explicit empty command. |
| [Unsent prompt](../apps/desktop/src/renderer/drafts.ts) | The core keeps it on disk by project, purpose and session until it is sent or cleared. An unfinished idea is one of them, by project. The window has a copy while an editor shows it or a save is open. |
| [Pending comment](../apps/desktop/src/renderer/use-comment-draft.ts) | The window keeps the passage and edited words by discussion until acceptance or dismissal. This covers navigation. Reloading the window clears in-memory recovery data. |

Keep unsaved input recoverable when a save fails. Give the user a visible way to retry or discard it. Test both a new draft and an edit to saved content.

## What can happen while we wait?

- **Refreshes.** A repository ID alone cannot distinguish two lookups for the same repository. Only the latest request may update the view. [Resolve requests out of order in a test.](../apps/desktop/test/launch-branches.test.ts)
- **Retries.** A lost reply leaves the outcome unknown. Reuse the [submission ID](../apps/desktop/src/renderer/submissions.ts) for the same pending message. A late reply may clear only its own ID.
- **Destructive actions.** Bind [confirmation](../apps/desktop/src/renderer/completion/completion-rules.ts) to the reviewed changes and cleanup terms. Recheck them at execution. A double-click guard in the renderer complements [duplicate handling in core](../packages/core/test/completion/completion.test.ts).

## How will we catch a regression?

Reproduce the failure at the smallest layer that can observe it. Control the order of events directly. The [interrupted cleanup tests](../packages/core/test/worktrees/interrupted-cleanup.test.ts) pause Git at a known step. The [comment scenarios](../tests/scenarios/comments.spec.ts) reject a save before or after the user returns. Neither race needs a guessed delay.

A test earns its place when it fails once the behavior it names is broken, and still passes when only the code behind it is rearranged.

- Never mirror or copy the implementation into the assertions.
- Every test must be able to fail. If it passes while the logic is broken or hardcoded, rewrite it.
- Test inputs, observable outputs, edge cases and side effects, not internal state or private calls.
- Do not mock what is being tested, and do not stub a value only to assert that same value.
- Add no test when an existing one already covers the behavior. Extend that one instead.

To test a refusal, start from input that is accepted and break one part of it. Otherwise it may be refused for another reason.

Measure elapsed time and total worker time when optimizing tests. Preserve the behavior that made the test valuable. Follow the [verification workflow](../AGENTS.md#match-verification-to-the-change) and use the [check commands](development.md#check).

## What deserves a comment?

- Never paraphrase the code.
- Explain only why: business rules that are not obvious, workarounds, performance trade-offs and outside constraints.

## Review checklist

- [ ] What allowed the failure, and where does the fix prevent it across all affected paths?
- [ ] Could a new caller make the same mistake by forgetting a check or a step?
- [ ] Can you name the owner of each changed decision and the state it needs?
- [ ] What happens on a switch, a late reply, a second click or a failed save?
- [ ] Could a retry duplicate work or a changed preview reuse stale consent?
- [ ] Which check would fail if the original bug returned?

Report concrete findings with the triggering action, user impact and evidence. Label untested risks separately. For a bug fix, explain the root cause and the check that verified it.

## What to automate

The [renderer build test](../apps/desktop/test/renderer-imports.test.ts) catches circular runtime imports. The [fast test setup](../tools/fast-tests.ts) detects calls to Node child process helpers. Keep responsibility boundaries and readability in human review.

The [lint rules](../.oxlintrc.json) keep shared components in use, the window apart from Node and the core, and top-level `await` out of Electron main, where it can stall startup. Prefer a rule there over a written instruction. A check for broken local links in changed Markdown files is a candidate for further automation.
