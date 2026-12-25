# M1-A results

Workspace and desktop lifecycle from [M1](M1.md), measured on 25 December 2026 on an Apple M5 Max with macOS. Every reply came from the scripted agent. No real agent ran.

## What works

| Area | Behavior | Test |
| --- | --- | --- |
| Projects | A name is enough. A project starts with an empty discussion. The sidebar shows projects with open discussions, and Settings → Projects shows all of them | `workspace` |
| Discussions | Create, rename, close, reopen, show in other projects. The first message names a discussion until the user does. A discussion with a running reply cannot be closed | `workspace` |
| Agent choice | Global default, project override, choice per discussion. A new backend clears model and thinking level. An unavailable choice blocks sending and is never replaced | `workspace` |
| History | 30 turns at a time. The text being read stays in place when older ones arrive | `workspace`, 250 entries |
| Closing and quitting | Closing the window keeps runs going. ⌘W does nothing, so it cannot be closed by habit. Quit with active work asks: Stay open, or Stop and quit. SIGINT, SIGTERM and SIGHUP do not ask | `lifecycle` |
| Decisions and handoff | Add, edit or withdraw a decision in Handoff, choose what goes into the Markdown brief, copy or save it | `workspace` |
| Upgrade | A database written by the M0 code kept its 240 diagnostics entries, drafts and interrupted run. Checked once by hand. A smaller M0 fixture is a unit test | `store.test` |

69 unit tests and 33 desktop scenarios pass, including all M0 scenarios.

| Instances | Start, M0 → M1-A | Footprint, M0 → M1-A |
| ---: | ---: | ---: |
| 1 | 264 → 243 ms | 144 → 149 MB |
| 3 | 303 → 320 ms | 433 → 453 MB |

## Screens

[New project](previews/m1/new-project.png) · [Global agent settings](previews/m1/settings-agents.png) · [Agent choice](previews/m1/agent-choice.png) · [Shared request](previews/m1/shared-request.png) · [History](previews/m1/history.png) · [Handoff](previews/m1/handoff.png)

## Problems found and their causes

- **Stopping Octave from the terminal asked the quit question.** Chromium replaces signal handlers that were set before it is ready. They are now set afterwards.
- **A new discussion could lose its selection.** The answer to a command can overtake the events it caused. The window now waits for the discussion it was asked to show.
- **Text moved by 4 px when a reply ended.** A decision button was higher than the line it appeared in. That button is gone, and a test still checks that nothing moves.

## Limits

- **The system dialogs were not seen.** Tests answer the quit and save dialogs in code. The walkthrough covers how they look.
- **macOS only.** On other systems the last window quits the app, so runs do not continue without a window. There is no tray.
- **Projects cannot be deleted**, and have no repositories yet.
- **A discussion keeps its home project.** Decisions belong to their discussion, not to a chosen set of projects.
- **The brief is edited in its fields.** The Markdown beside them is a preview.
- **Tool activity is counted but not shown**, and reported usage is stored but not shown.

## Next: automatic decisions

Agreed with Patrick on 25 December 2026, to build after M1-A and M1-B are merged.

- The agent that replies also reports what the user decided, in the same turn. No extra model call.
- Octave records it at once and shows a small line in the discussion with **Undo**.
- Only the user's own choices count. A suggestion by the agent is not a decision until the user agrees.
- `DecisionRecord.sourceEntryId` holds the user's message. It is `null` for a decision written in Handoff.
- **Add a decision** in Handoff stays, for what the agent missed.

## For M1-B

1. Merge this branch, then run `pnpm install` for the lockfile.
2. Build the connector in `apps/desktop/src/core/entry.ts`. Runs with origin `scenario` always go to `ScriptedAgent`.
3. Keep `controlAgent` working for test profiles. The scenarios drive the scripted agent through it.
4. Report live backends next to the sample ones, with `kind: "live"`. The window needs no change to offer them.
5. Pass the launch environment on deliberately. `tools/launch.ts` removes everything that is not on its list.
6. Schema version 4 is in `packages/core/src/migrations.ts`. Changes from here on are a new entry in that list.
7. Run all scenarios again, then the [release check](M1.md#release-check) with a real agent.
