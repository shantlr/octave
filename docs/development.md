# Developing Octave

Reference for working on Octave. The [README](../README.md) covers installing and using it.

## Daily use on macOS

Open `/Applications/Octave.app` or run `open /Applications/Octave.app`. The app starts with live agents available and an empty workspace on first launch. Choose your agent before sending. The installed app always opens the same profile, independent of checkouts and development flags.

- The database is `~/Library/Application Support/Octave/personal/data/octave.db`.
- Before an existing database moves to a newer schema, Octave writes an SQLite snapshot alongside it as `octave.db.v<version>-<timestamp>.bak`. This covers the database only. Keep an independent backup of the personal folder.
- Existing development profiles, including any named `personal`, stay separate. There is no automatic import.

After merging, choose **Rebuild & Restart** in Settings → Updates or in the Octave menu, or press ⇧⌘R. The page compares the installed build with local main and lists the commits in between. When there is an update, an icon beside Settings in the sidebar leads there. Nothing is pulled. The build runs in the background while you work, with its progress at the bottom of the sidebar, and Octave restarts when it is ready. If the build fails, Octave stays open and the page has the log. If you quit during the build, the new app is installed without opening. Only the app in Applications offers this, and it builds in the checkout that it came from, which must be on main without uncommitted changes.

The first installation, or an app from before this button, needs `pnpm update:app` from the main checkout. The button runs the same command. It uses local main, installs locked dependencies, builds and verifies the app, requests a normal Quit, replaces the bundle in Applications and waits for the new window. Choose Stay open if agents need to keep working. If Octave stays open for 60 seconds, installation stops. Settings shows the installed Git revision. The bundle is ad hoc signed for local use. `pnpm package:mac` builds without installing. Outside Applications, a packaged build opens a development profile of its own, named after its checkout and ending in `-packaged`, so a branch cannot upgrade your personal database.

### Implementation permissions

Choose **Ask** (the default) or **Auto** at launch or beside the message box, even while the agent works. Starting an implementation saves the choice for the repository’s project. Cancelling leaves it unchanged. The composer saves your choice for future runs in the project, including resumed sessions. During a run it also asks that agent to switch and shows the mode the agent confirmed. If a working agent declines the switch, the new choice applies next run. Choose **Undo** to restore the current mode as the project default. Pending requests still need your answer. Discussions stay read-only.

Ask shows requests the agent sends to Octave. Auto lets Claude Code or Codex review actions and approve or deny them without asking you. You still answer any requests they forward. Use Auto only for projects you trust. At launch, if the agent cannot confirm the selected mode, Octave stops before sending the prompt. Switch to Ask or choose a supported model.

## Develop

You need Node 22.18 or newer and pnpm 11.

    pnpm install
    pnpm dev                                          # opens Octave and reloads on changes
    pnpm dev --scenario empty --profile m1            # start from nothing
    pnpm dev --scenario interrupted-agent --profile b # a second, separate Octave from the same checkout

Each worktree has its own profile, so its data survives a restart. The window shows the profile, scenario and branch at the bottom left. Stop with Ctrl+C.

| Option of `pnpm dev` | Effect |
| --- | --- |
| `--scenario <name>` | `busy-workspace` (default), `project-knowledge`, `knowledge-topics`, `interrupted-agent`, `long-history` or `empty` |
| `--agents <mode>` | `samples` (default), `replay` for recorded sessions of real agents, or `live` for your subscriptions. `pnpm start` takes it too |
| `--profile <name>` | Uses an additional profile of this worktree. At most 28 lowercase letters, digits and hyphens |
| `--reset` | Deletes this profile's data first. Refuses while Octave is open for it |
| `--hidden` | Runs without a visible window |

Scenarios send their sample request once per profile. Add `--reset` to watch one again from the start, or to see `empty` without the data of an earlier scenario.

Development profiles are in `~/Library/Application Support/Octave Development/profiles` on macOS. `OCTAVE_DEV_PROFILES` selects another folder.

Run `pnpm profiles` for a read-only inventory. On macOS, `pnpm dev`, `pnpm start` and successful `pnpm update:app` runs check the default development folder. Cleanup runs only at those times.

- After 24 hours without writes, Octave deletes Chromium’s HTTP, JavaScript and graphics caches from closed development profiles, including idle registered worktrees. Chromium rebuilds these on demand. Databases, local storage, cookies and logs stay in place.
- After 14 days without writes, profiles unmatched by this repository’s registered worktrees qualify for Trash. Cache cleanup does not restart this timer. Merging alone never removes a profile.

New development profiles remember their checkout, which also protects another clone while its folder exists. Old profiles lack this information. To keep an unmatched profile indefinitely, put an empty file named `.keep` in its root. Personal profiles, custom profile roots, Chromium locks and nonempty implementation folders are protected. Restore a trashed folder with Finder’s Put Back before emptying Trash.

Hidden windows on macOS use a changed copy of Electron, `background-electron-<version>` in `~/Library/Application Support/Octave Development`. All worktrees share it, because macOS shows a "Verifying" window at the first start of every new copy. You can delete it. The next hidden start makes a new one, and macOS checks that one again.

## Check

`pnpm check` runs only the files and Electron scenarios you select. Repeat `--scenario` to share one build. Add `--headed` to watch the windows. The dialog test below checks the transition itself and reduced motion. Saved screenshots disable animation.

    pnpm check --scenario workspace --grep "fades both ways"
    pnpm check test-runs.test.ts --scenario smoke --scenario failure-report

After the affected checks pass, finish code changes with lint, typecheck and one full run of the unit and integration tests. It leaves out the Electron scenarios, so run the affected ones before. Choose one finish command. Only explicit `--live` jobs use your subscription. They run together after all local checks pass.

    pnpm check --finish
    pnpm check --finish --live desktop --live steering

For quick feedback across the repository, `pnpm test:fast` runs logic and local storage tests without waiting for other worktrees. The fast project checks for calls to Node’s child process helpers. The integration project includes Git worktrees, shells and agent adapters. The [Vitest configuration](../vitest.config.ts) selects fast files and assigns the rest to integration. Both run in the full suite.

Individual commands are also available.

    pnpm lint                                     # rules in .oxlintrc.json
    pnpm typecheck
    pnpm test:fast                                # quick local checks
    pnpm test:integration                         # integration checks without Electron
    pnpm test                                     # both groups in a single run
    pnpm test:e2e                                 # real Electron windows, hidden
    pnpm test:e2e --scenario parallel-instances   # or smoke, workspace, history, experiment, agent-settings, account-check, inventory, pinned-models, model-selector, drafts, session-notes, files, large-images, comments, ideas, idea-attachments, memory, reply-sources, studio, map, whole-flow, phone-preview, element-comments, tweaks, set-aside, brief, living-brief, brief-progress, handoff, handoff-modal, review, resize, implementation, terminal, open-in, git-graph, lifecycle, worktrees, failure-report
    pnpm build && pnpm start                      # a build that needs no server
    pnpm measure:agents                           # storage and duplicates, from recordings
    node --disable-warning=ExperimentalWarning tools/check-vps.ts   # runners over SSH, in Docker with a second disk
    node --disable-warning=ExperimentalWarning tools/check-runner-agents.ts   # only the agents on a runner, or one part: install, steering, outages, updates, storage, refusals, older, patches
    node --disable-warning=ExperimentalWarning tools/check-runner-connection.ts   # only the shared connection, or one part: text, watch, many, transfer
    node --disable-warning=ExperimentalWarning tools/check-runner-files.ts   # what the file pane reads and downloads from a Linux runner, also on a second disk
    node --disable-warning=ExperimentalWarning tools/measure-runner.ts   # start, output and tool calls of a runner that is 100 ms away
    node --disable-warning=ExperimentalWarning tools/check-runner-programs.ts   # what is installed on a runner and removed again, with real packages, or one part: incomplete, storage, arm64, x64
    node --disable-warning=ExperimentalWarning tools/check-old-programs.ts   # when old programs leave a runner and what keeps them, or one part: login, agents
    node --disable-warning=ExperimentalWarning tools/check-runner-tools.ts   # Node and package manager of a repository, with the real mise, or one part: installs, agents, octave, arm64, x64
    node --disable-warning=ExperimentalWarning tools/check-machine-setup.ts   # required and optional system packages in a runner's setup, with the real apt
    node --disable-warning=ExperimentalWarning tools/check-runner-builds.ts   # builds and desktop tests in the sandboxes of the real agents, or one part: sandbox, claude, codex
    node --disable-warning=ExperimentalWarning tools/check-runner-permissions.ts   # which commands of the real Claude Code run or ask on a Linux runner, `--show` prints its results
    pnpm baseline                                 # start time and memory of one and three instances
    pnpm measure:resize                           # frames, renders, layout and paint while each divider moves, see docs/resize-performance.md

`pnpm test:e2e` also takes `--grep <title>`, `--repeat <count>` and `--headed`. Hidden runs use a copy of Electron that macOS keeps out of the Dock. On Linux the windows are always shown, because hidden ones draw almost no frames there. Start the command with `xvfb-run -a` for a virtual display. Electron runs can overlap because each has its own temporary folder. Runs in one checkout, including the live tests, share the last finished build and say whether they reused it. They build again when the content of the source, a copied file, a dependency or the build script has changed, or the Node version. At the end, a run lists its slowest tests and writes the time of every test to `test-reports/<run>/times.txt`. A full `pnpm test` or `pnpm test:integration` runs alone across worktrees. Runs enter in queue order, so later Electron jobs wait behind a queued full suite. All participating worktrees need the queue update for this ordering. The runner reports [queue and execution times](test-timing.md) separately. Fast and targeted Vitest checks can run at any time. When the Mac slept during a run, the run says so at its end, see [sleep during a run](test-timing.md#sleep-during-a-run). A failed test leaves `test-reports/<run>/…/report.json` with the instances, their latest events and the command that repeats it. It has no message text or private paths. Set `OCTAVE_SCREENSHOTS` to a folder to keep a picture of each step of the `workspace`, `review` and `terminal` scenarios.

The Docker checks play the agents on this Mac, below the real adapters in the container. Two parts differ: `refusals` starts the real agents with an invented account and broken settings, and `check-runner-programs.ts` downloads the real packages, once more for x64, which Docker emulates on a Mac with Apple silicon. `check-remote-access.ts`, `check-runner-permissions.ts` and `check-runner-tools.ts` use the real Claude Code with a scripted model, and the last one also the real Codex with an invented account. The last two take the restrictions of Docker off their containers, because the sandbox of an agent cannot start inside of them. `check-runner-tools.ts` downloads its tools each time, and its part `octave` runs typecheck, lint and the fast tests of the last commit in the sandbox of an agent. `check-runner-builds.ts` does the same with the working tree of this repository. Its parts `claude` and `codex` install it with build scripts, load `node-pty`, start Electron, and run the steering tests and the `implementation` and `completion` scenarios on a virtual display. Their screenshots are in `test-reports/screenshots/runner-<agent>`. `failOnLinux` names the tests that also fail on Linux without a sandbox. None of them needs an account. The volume `octave-test-runtime` keeps Node and the adapters for later checks, about 1 GB. `docker volume rm octave-test-runtime` removes it.

`tools/record-claude.ts` and `tools/record-codex.ts` test real agents on a runner in a disposable container. Both need a sign-in in the browser, so only a person can run them live: `--live --smoke`, `--live --decision` with a correction during the reply, or `--live --workflow`. Use `--rehearse` with the same option first.

### Temporary files

Electron keeps its temporary folder in the profile. Agents, their commands and setup commands get the one of the system, the same as in a terminal. It is whatever `TMPDIR` says when Octave starts.

Each run of `pnpm test`, `pnpm test:e2e`, `pnpm baseline`, a `measure:` script or a `live` script makes a private folder in there before it starts anything else. Use `node tools/disposable.ts <script>` to give another script the same.

| What | Where | Until |
| --- | --- | --- |
| Profiles, fixtures, worktrees, Playwright artifacts and browser profiles, and all that uses `TMPDIR` | `octave-run-<random>` in the temporary folder. On Linux in `/tmp` when the path of the temporary folder is long, as in the sandbox of an agent, because Chromium puts its socket there | The run ends |
| The socket that Chromium makes for each Electron on macOS | `/tmp/octave-run-<random>`, because its path has to be short and Chromium does not read `TMPDIR` | The run ends |
| Sockets of stand-in agents | `/tmp/octave-fixture-<random>` | The fixture ends, or the run |
| Folders that an agent must not be able to write to without a question | `live-worktrees` beside the development profiles, or `node_modules` | The run ends |
| Compiled test files of Playwright | `apps/desktop/out/test-transforms` | The checkout goes, or there are more than 128 MB |
| Reports, times and screenshots, and the logs of `pnpm live:all` in `live-<run>` | `test-reports` | The checkout goes |

A small helper process removes the private folders, also when the run was killed. It first gives the programs of the run 5.5 seconds to notice, then looks up to five times within 15 seconds whether something still uses the folders, and then ends. It removes a folder only when its device, its number and a secret in it are those of this run. Links are removed, and never what they lead to.

What it cannot be sure about stays. So does the folder of a fixture that did not end in order, which is worth a look. Both have a record in `test-reports/recovery`. The next run of the checkout tries each record once more, and `pnpm test:leftovers` does that at any time and lists what is kept for a look. Delete that by hand afterwards. Nothing ever searches a temporary folder for old files, so what older versions left there is yours to delete.

Use `trackedFolder` from `tools/run-folders.ts` for a folder that cannot be below `TMPDIR`. The run then removes it as well.

All tests together need about 24 MB of compiled files, so the limit is rarely reached. Only the end of a run removes the oldest ones, and only when no other run of the checkout uses them. Otherwise the last of these runs does it. Playwright compiles again what is missing.

For changes to agent behavior, choose the relevant real agents as described in [AGENTS.md](../AGENTS.md). `pnpm live` and the `live:` scripts use your subscription. Together they may use 50 million tokens in 24 hours, in any number of tests, at most three at the same time, and they delete their sessions afterwards. A test that cannot say all that it used counts as its whole token limit, and fails if it completed:

    pnpm live <claude-code|codex> <scenario> --purpose "why"   # one agent without a window, --save records it
    pnpm live:desktop                                          # four short messages in a hidden Octave
    pnpm live:steering                                         # three replies, with a message in the middle of each
    pnpm live:runner                                           # both agents with the program and settings of a remote runner, on this Mac
    pnpm live:temporary                                        # which temporary folder the commands of both agents get, supports --rehearse
    pnpm live:runner-permissions                               # what both agents ask there, and what they say about a denial, supports --rehearse
    pnpm live:all desktop memory "implementation --auto"       # several of these side by side, `--rehearse` uses nothing
    pnpm live:research                                         # both agents read a fresh sample value in chat and drafts, and Claude Code uses the web, `--only web` does that part, supports --rehearse
    pnpm live:brief <scenario>                                 # one draft of a brief, `settled --save` records it
    pnpm live:brief-desktop                                    # a draft beside a reply in a hidden Octave
    pnpm live:canvas --brainstorm                              # conversational interactive mockup, supports --rehearse
    pnpm live:canvas                                           # mockups on the map by both agents, `--rehearse` uses nothing
    pnpm live:canvas --map                                     # a feature with a branch and a planned screen, then a review of two changes, `--rehearse` uses nothing
    pnpm live:capture                                          # what both agents report to the memory, `--rules` for lasting rules, `--rehearse` uses nothing
    pnpm live:capture --quality                                # a choice among suggestions, and a problem until it is solved, `--rehearse` uses nothing
    pnpm live:evidence                                         # what agents know about merged and reverted work, `--rehearse` uses nothing
    pnpm live:squash                                           # both agents prepare squash messages by themselves, `--rehearse` uses nothing
    pnpm live:conflict                                         # both agents bring main into a shared branch that conflicts with it, `--rehearse` uses nothing
    pnpm live:inventory                                        # the list of tools and skills beside both agents in both roles, `--rehearse` uses nothing
    pnpm live:living-brief                                     # when both agents write and update the brief of a discussion, `--only codex` asks one, `--rehearse` uses nothing
    pnpm live:living-brief --coordination                      # when work stays in one brief, gets one of its own or is merged again, `--rehearse` uses nothing
    pnpm live:living-brief --answers                           # queued answers to open questions in one message, `--rehearse` uses nothing
    pnpm live:living-brief --handed-off                        # new work after a Handoff gets a brief of its own, `--rehearse` uses nothing
    pnpm live:memory                                           # project knowledge with both agents, `--rehearse` uses nothing
    pnpm live:memory-settings                                  # the memory as installed, `--packaged` uses a copy of the packaged app, `--rehearse` nothing
    pnpm live:new-discussion                                   # the first prompt and a note from the dialog to both agents, and an implementation in one step, `--rehearse` uses nothing
    pnpm live:outage                                           # both agents lose their provider, and are ended in the middle, `--rehearse` uses nothing
    pnpm live:permissions                                      # what both agents ask in Brainstorm and Implementation, and how they go on when their sandbox stopped a command, `--rehearse` uses nothing
    pnpm live:review                                           # comments on code for both agents, `--rehearse` uses nothing
    pnpm live:implementation --auto                           # switch modes while both agents work and resume in Ask
    pnpm live:implementation                                  # both agents implement something small, `--rehearse` uses nothing
    pnpm live:canvas --pasted                                  # a pasted page that goes along with a message, `--rehearse` uses nothing
    pnpm live:canvas --comments                                # comments on parts of a mockup, for Main and a side thread, `--rehearse` uses nothing
    pnpm live:canvas --aside                                   # which mockups both agents set aside from the talk, `--rehearse` uses nothing
    pnpm live:understanding                                    # feedback on a text, tweaks in the Studio and who leads the discussion with both agents, `--part talk`, `studio` or `lead` does one, `--rehearse` uses nothing
    node packages/agent-acp/live/terminal.ts --live            # a terminal beside each agent, `--rehearse` uses nothing
    pnpm live usage                                            # today's count

## Where things are

    apps/desktop         Electron main process, preload script, core process entry and React window
    packages/core        projects, discussions, runs, storage, prices and the scripted agent, without Electron
    packages/agent-acp   Claude Code and Codex over ACP, recordings, replay and live tests
    packages/agent-runner  the background process of an agent with its journal and recovery, for This Mac and runners
    packages/contracts   data, commands and events that all parts share
    tools                build, development launcher, test runner and baseline
    tests                scenarios against real windows

## Documents

- [Product notebook](../BRAINSTORM.md)
- [Desktop architecture](architecture.md)
- [Engineering principles and review checklist](engineering-principles.md)
- [Code quality audit and refactoring history](code-quality-audit.md)
- [Projects and discussions](domain.md)
- [Open in an editor](open-in.md)
- [Agent testing strategy](agent-testing.md)
- [First working discussion](core.md)
- [Original Grid preview](previews/grid-brand.png) and [local interactive study](studio.html)

## Milestone history

[M0](M0.md) gives independent desktop instances ([results](M0-results.md)). The workspace part of [M1](M1.md) adds projects, discussions, agent settings, history and handoff ([results](M1-A-results.md)). Settings → Agents shows which agents are ready on this Mac, and an agent that is turned off there is hidden everywhere else. Claude Code and Codex answer through ACP ([results](M1-B-results.md)), in the installed app or when a development launcher uses `--agents live`. Usage is kept for each model and compared with API prices ([results](M1.5-A-results.md)), and each finished reply can show it ([results](M1.6-B-results.md)). Passages of a reply can have comments that go out with the next message ([results](M1.5-B3-results.md)). A message can also reach an agent while it works, and the agent choice shows what is left of each subscription ([results](M1.7-results.md)). Each project keeps notes and suggestions in Ideas ([results](M2-A-results.md)). An agent can draft the brief of a discussion, and an approved brief stays as it is ([results](M3-A-results.md)). During a discussion, the agent also writes the brief itself once the direction is clear, and keeps it current in a pane that takes edits and comments ([how](discussion-instructions.md#brief-file)). A discussion can hold HTML mockups beside the chat, in the Design Studio ([results](M3-B-results.md)), and its map shows every screen of a feature, also planned ones, and leads through what changed since the last review ([how](discussion-instructions.md#map-and-review)). Phone shows any mockup on the screen of a device, or in a size that the person named for all projects. Any part of a mockup can have comments that go out with the next message ([results](Studio-element-comments-results.md)). A palette over a mockup lets a person try alternatives and sliders without a message for each ([how](discussion-instructions.md#tweaks)). A brief can carry the approved one, and leaves Octave as a folder that opens anywhere ([results](M3-D-results.md)). A project can also name local repositories, whose changes appear in a read-only review pane beside the discussion ([results](M3-C-results.md)). An approved brief or a quick fix can be implemented by an agent in a checkout and on a branch of its own ([results](M4-B-results.md)). Its commits can then be merged into a local branch from the review, as one squash commit or with all of them, and its checkout removed ([results](M4-D-results.md)). What earlier discussions settled goes along with a message, and the Knowledge pane shows and corrects it ([results](Memory-B-results.md)). Agents report what was settled, for later discussions ([capture](Memory-A-results.md), [settings and budget](Memory-C-results.md), [solved problems](Memory-relevance-results.md), [rules and topics](Memory-topics-results.md)). The memory also knows which work was approved, merged, reverted or dropped, with Git as the only witness of a merge ([results](Memory-D-results.md)). In development, replies default to a scripted agent, and no credential or subscription is involved.
