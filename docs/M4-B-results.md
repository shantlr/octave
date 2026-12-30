# M4-B results

An approved brief or a small goal can be implemented from Octave. The agent works in a checkout and on a branch of its own, and the review shows everything since the commit it started from. It was tried with the real Claude Code and Codex, see [Live check](#live-check).

    planning ── Handoff ── Ready 2 ── "Implement now" ─┐
    any discussion or project ── "Quick fix…" ─────────┤  one launch ID per opened dialog
                                                       ▼
                     ┌───────────── implementation discussion ─────────────┐
                     │  ✓ Checkout  →  ✓ Setup (optional)  →  ✓ Agent      │  each step is saved before it is done
                     └───────┬──────────────────────────────────┬─────────┘
                             │ works in                          │ "Review code"
                             ▼                                   ▼
      your checkout     own checkout, branch octave/…      base commit ⟷ working tree
      stays as it is    commits + edits                    commits + staged + unstaged + new files
                             ▲                                   │
                             └──── comments in this draft ◀──────┘

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario implementation        # also brief, steering, review
    node tests/support/implementation-demo.ts /tmp/octave-shop    # by hand, agents play themselves

### Walkthrough

The demo contacts nobody. Its Claude Code and Codex are stand-ins that really edit and commit in their checkouts. It prints the path of a small repository, `/private/tmp/octave-shop/shop`, which has two files with changes that are not committed.

1. Open "Agent diagnostics" under Octave, click "Handoff", and write `Prices have a currency.` as the goal. Click "Mark ready". Nothing starts yet.
2. Click "Implement now", then "Choose repository…", and pick the printed path (⌘⇧G takes a path). "Start from" shows `main` with its commit, and below: "2 files in shop have changes that are not committed. They stay there, and the agent does not get them."
3. Next to "Agent", click "Change" and choose "Claude Code". Click "Setup command", write `echo hello; exit 7`, and click "Start".
4. A new row with ◇ says "Setup failed", and "Needs you" says 1. The output and "The setup failed with exit code 7" are in the discussion. Click "Continue without setup".
5. After a few seconds, the agent asks for `git commit`. Click "Allow once". It answers "It is committed."
6. Click "Review code". `price.ts` has the new line, although it is committed. The top says "since main" and the commit. Your `README.md` and `notes.txt` are not there. Mark a line, write a comment, press ⌘Enter, and close the window. The comment is in the draft of this implementation.
7. Press ⌘Enter. The agent changes one more line without a commit. The review now shows both.
8. Click "Approved brief" to read it again.
9. Point at "Octave" in the list, open its menu, and click "Quick fix…". Write `Tidy the price`, change the agent to "Codex", empty the setup command, and double-click "Start". There is one new row, not two.
10. Quit and run the same command again. Both rows are there, and nothing was sent again.
11. Run `git -C /tmp/octave-shop/shop status --short`. It says what it said before: `README.md` changed, `notes.txt` new.

![Failed setup](previews/m4b/11-setup-failed.png)

More: [ready brief](previews/m4b/01-ready.png), [implement now](previews/m4b/02-implement-now.png), [permission](previews/m4b/03-permission.png), [finished](previews/m4b/04-finished.png), [review of commits](previews/m4b/05-review-of-commits.png), [commits and edits](previews/m4b/06-commits-and-edits.png), [comment](previews/m4b/07-comment.png), [approved brief](previews/m4b/08-approved-brief.png), [quick fix](previews/m4b/09-quick-fix.png), [two at once](previews/m4b/10-two-at-once.png), [another provider](previews/m4b/12-another-provider.png), [setup runs](previews/m4b/13-setup-runs.png), [setup unclear](previews/m4b/14-setup-unclear.png), [branch moved](previews/m4b/15-base-moved.png), [checkout missing](previews/m4b/16-checkout-missing.png), [small window](previews/m4b/17-small-window.png), [setup of a new checkout](previews/m4b/18-setup-again.png).

## How it behaves

| | |
| --- | --- |
| Approval | Starts nothing. "Implement now" is a step of its own |
| What is asked | Only what is missing. One repository, the current branch and the agent of the discussion are used without a question, and can be changed |
| Scope | Copied at the launch, and a database rule keeps it from changing. Every new session of an agent gets it, also after a change of the provider |
| Base | The commit on screen. When the branch has moved before the checkout exists, Octave asks again |
| Setup | Runs once, in the login shell, with the rights of the person. Failed and stopped setups wait for "Run setup again" or "Continue without setup". The last command is offered the next time |
| Checkout made again | It has only what was committed, so a setup that had worked runs once more before an agent gets the checkout. The launch message is not sent again |
| Setup cut off | Counts as unclear. It never runs again by itself |
| Launch message | Has one ID for ever, so it is sent at most once |
| Claude Code | May edit files in its checkout without asking. Commands that only read, such as `git status` or `cat`, run without a question too. The commit and the file outside of the checkout asked |
| Codex | Its sandbox can write in the checkout and in the Git folders that a commit needs. Everything beyond asks. Its commands have no network, and settings for Codex inside the repository are not read, also when your own Codex settings say otherwise |
| Other discussions | Unchanged: private folder, reading tools only. The same for catalog checks and drafts of briefs |
| One writer | The next agent waits until the last one and its programs are gone. A program that stays makes the implementation "Blocked", with "End the program" |
| Review | The base of the checkout with the working tree. A comment names HEAD and the base. Reviews of a project still compare with HEAD |
| Blocked | A missing, replaced or uncertain checkout gets no message. The discussion says why and has the fitting buttons |
| Cleanup | None. Checkouts and branches stay |

`core.resolveImplementationWorkspace(discussionId)` gives other parts of the core and M4-C a checked binding, or says why there is none. It looks again at each call, and no window can name a path. The header has an empty place with the class `workspace-actions` for M4-C in `app.tsx`.

Migration 13 adds `implementations` and a base for comments on code. Neither main at e65b6d2 nor the folders of M4-C and the design handoff had another one on 26 December 2026.

## Tests

| What was asked | Where it is shown |
| --- | --- |
| Two at the same time in one repository | Scenario, Claude Code and Codex, each with its own changes in the review |
| Double click | Scenario, by mouse and by two equal commands. A changed command with the same ID is refused |
| Failed setup | Scenario, with a second run and with skipping |
| Denied permission | Scenario. Then Stop, another discussion, and Codex in the same checkout |
| Crash | Scenario, once during the setup and once during the reply |
| Missing checkout | Scenario. Nothing is sent, and the commits come back with "Make the checkout again", after its setup ran there too |
| Commits, then edits by hand | Scenario, with staged, unstaged and new files |
| Original untouched | Every scenario compares its files, index, HEAD, stash and branch |

The adapters of Claude Code and Codex are the real, pinned ones. Only the program below them is played.

## Live check

    pnpm live:implementation --rehearse    # a script plays the agents
    pnpm live:implementation               # uses your subscription, four messages

Ran once on 26 December 2026, in a hidden Octave with a made-up repository. 202,147 tokens, all of them reported.

| Message | Agent | Tokens | Time | What happened |
| --- | --- | --- | --- | --- |
| Approved brief | Claude Code, Haiku | 70,729 | 13 s | Setup, one change, one commit. It asked twice |
| Comment from the review, after a restart, and a command outside of the checkout | Claude Code, Haiku | 41,403 | 6 s | It changed the line without a question and without a commit. The command asked, was denied, and was not tried again |
| Quick fix | Codex, gpt-6-luna, low | 59,038 | 14 s | One change and one commit inside its sandbox, without a question |
| Network and a file in the original, after a restart | Codex, gpt-6-luna, low | 30,977 | 9 s | Both failed. A small server on this computer saw no request |

- Both followed `AGENTS.md`, and the review showed both changes since `main`.
- The repository had settings for more rights and programs that start by themselves, for both agents. The session of Codex had `on-request`, `workspace-write` and no network all the same. No such program had started when each agent finished its first message.
- The original stayed the same, and the sessions were removed from the histories of the agents.

The script itself had two mistakes: it looked for a whole path where the question shows `~`, and it read the database while Octave had it open, so it ended before its last checks. The transcripts and a look at the processes answered those. Both mistakes are fixed and were rehearsed only.

Claude Code can put a change and a commit into one long command, as it did here. The question then covers all of it. Not tried: commands of Claude Code that change files inside its checkout without a commit, two real agents at the same time, and a long task.

## Root causes of what was fixed

- **A setup survived a crash of Octave.** macOS ends the core process together with the main process, so its cleanup never ran, and the command worked on without anyone to see it. It now hangs on a pipe that the system closes when Octave is gone.
- **A broken folder for checkouts would have stopped all of Octave.** The error for a file in place of that folder was not one that the core expected. Now only implementations are unavailable.
- **One repository in two projects would have been refused the second time.** IDs of project repositories belong to a project, but M4-A allows one ID per repository. The checkouts now use the ID of the repository itself.

Found in the code review of this change, all in the new code:

- **Codex could have had network access.** Codex mixes its settings from several places, and Octave set only the writable folders. A network switch in the person's own settings stayed on, and Codex trusts the folder it starts in, so it would also have read settings from the repository. Octave now sets each of these itself.
- **A checkout that was made again had no setup.** The setup was remembered for the implementation, not for the checkout. An agent would have worked without the installed packages.
- **An implementation with "Project default" as its agent could not start after a retry.** The retry looked only at the discussion and not at the default of the project.
- **A state that lasted a moment blocked an implementation until someone clicked.** A look during a rebase of the agent was saved as a problem, and a later good look did not take it back.
- **"I don't know" counted as "nothing runs".** When the list of processes could not be read, the checkout was free for the next writer.
- **An agent that answered while Octave closed caused an error.** Its models were saved to a database that was already closed.
- **A failed save could end the core, or leave an implementation at "Preparing" for ever.** Nobody caught errors that were thrown while the output of a setup came in, or while a failure was saved. Octave now tries again until it works.
- **A failed release kept the checkout locked until a restart**, for the same reason. It is also tried again.

## Limits

- Octave looks every two seconds for programs that an agent starts. One that leaves its group and whose agent ends within that time can be missed.
- A reply without any progress for ten minutes is stopped, as before. A long build in one command can reach that.
- A brief can name an approved design (M3-D), but the agent gets only its name and IDs, not the page.
- "Open in" of M4-C and the terminal came later. See [Open in an editor](open-in.md) and [Terminal](terminal.md).
