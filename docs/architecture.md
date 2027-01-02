# Octave desktop architecture

**Agreed** — desktop first, a modular monolith, and independent development and testing of concurrent changes. There is no browser product planned. The HTML studies remain disposable design references.

**Stack decision** — Electron, TypeScript, React, Vite, pnpm, SQLite, Vitest and Playwright. Begin with [M0 desktop isolation](M0.md), then build the [working discussion milestone](core.md). The process layout and library choices beyond that stack are recommendations.

See [Renderer state](renderer-state.md) for state ownership, selectors, updates and render measurements.

## What development should feel like

Imagine using Octave to direct two agents working on Octave itself.

    Daily Octave                  Real projects and runs
       |
       +-- Worktree A             Sidebar changes
       |     +-- Octave Dev A     12 sample projects, private database
       |
       +-- Worktree B             ACP reconnect changes
             +-- Octave Dev B     Delayed replies, private database

Both agents can launch a real desktop build, inspect it, change their branch and rerun tests concurrently. A migration failure, hot reload or stop command in B must leave A and the daily app alone. This is a development requirement even before Octave learns to manage worktrees.

## One desktop application

    Desktop window · Original Grid
             |
       narrow preload bridge
             |
    Electron main · window lifecycle, native menus, profile lock
             |
       private process messages
             |
    Octave core · one modular monolith per profile
       ├── Projects, discussions and knowledge
       ├── Runs, permissions and diagnostics
       ├── Local store · SQLite and revision files
       └── Local runs · one private journal per connection
                          |
                 Detached supervisor
                          |
                  Runner · ACP over stdio
                          |
                 Claude or Codex adapter

The desktop ships the core, supervisor and runner together. The core owns workspace data. For user conversations and implementations, each live ACP connection has a dedicated runner and supervisor. Scripted samples, recordings, catalog checks, draft requests and background memory work stay in the core.

**Restart and update.** Quit leaves supervised agents running. The desktop still warns about work that ends with the core. The runner records output in a profile-private SQLite database under `data/runners`. The next core opens the original connection by UUID and checks the profile path, provider access mode and journal protocol (`user_version` 1). An unknown protocol, another profile or a failed connection affects only that run. Octave never takes it over. See Startup below. Messages after the committed sequence enter the workspace in order. Permission answers are keyed by request. Tools that need the core can time out while it is closed.

**Storage on a runner.** Each runner has a storage folder, `~/.octave-runner` by default. It holds the repository copies, checkouts, discussion files, run records and package caches, and the programs that Octave installs. Only the worker, its locks and its notes stay in `~/.octave-runner`. A session keeps its data in the folder that it began in, so a change in Settings only affects new ones. The programs always come from the folder that is set now, for every session. The next start installs them there, and the old copies go once no agent uses them. The worker creates a folder only when somebody chooses it. Later it opens the records there and nothing else, so an unmounted disk stops new turns instead of filling the disk below it.

**Agents on a runner.** A remote runner runs an agent with the same program as this Mac: `packages/agent-runner`, with its supervisor, journal, recovery and the ACP adapters. Only the way to reach it differs. The worker starts the program with a job that holds just what the run needs, with the paths of the runner. The core then follows the journal over one SSH connection (`--serve`), as JSON lines in both directions ([run-output.ts](../packages/core/src/run-output.ts)). The rules for messages to a working agent exist once, in the program.

- The core numbers nothing by itself. After a lost connection or a restart it reads everything after the last output it saved. A message, an answer and a tool call have an ID, and count once on the runner and once in the core, so each can go out again.
- A message counts as read when the agent has it in its conversation. After a stop, or after the end of the reply, the journal gives an unread one back. After a restart of the machine nothing starts again: the run is interrupted, and a message that the agent may have got is unknown.
- Nothing that waits for Octave or for the agent has a time limit there, so a call of an Octave tool waits while the laptop is closed. A request for a permission waits in the same way. See [Standard permissions](standard-permissions.md#on-a-runner) for what the person decides there.
- A run ends in the core once its programs are gone and, in a brainstorm, its files are on the Mac. The runner deletes the journal after the core has read all of it. When the runner is away at that moment, the core does this later ([ended-runs.ts](../packages/core/src/runners/ended-runs.ts)). It also does so when a session is closed. One record that cannot be removed does not hold up the others.
- A run that began with an older worker is followed to its end. It takes no messages, so they wait in the queue.

**The connection to a runner.** Everything Octave does at one runner goes over one SSH connection ([connection.ts](../packages/core/src/runners/connection.ts)). It uses the sharing that OpenSSH has built in (`ControlMaster`), so aliases, keys, jump hosts and a `ProxyCommand` work as in a terminal. The runner sends new output as soon as the agent has written it.

- A process holds the connection open for as long as Octave holds its input. So it ends with Octave, also after a crash. After 10 minutes without a request it closes by itself.
- The socket is in a temporary folder named after the process of Octave. Two copies never use each other's, and a new start removes what a crashed one left. The `ControlPath` of the person is only used when Octave cannot open its own connection, and nothing is ever opened or closed there.
- When the server has no session left on the connection, `ssh` opens another one for that request. When it does not allow sharing at all, each request has its own for a minute, and then Octave tries again.
- What is large has its own connection, so that a stop or an answer never waits behind it, for example a checkout or a big attachment.
- A dead connection is noticed after 15 to 20 seconds. After sleep, or when this Mac loses an address, new requests go over a new connection at once. Octave asks the old one for a sign of life and closes it after 8 seconds without. Whoever followed a run goes on where the journal was read last.
- Changed SSH settings count for the next request. What already runs keeps its connection.
- The worker lets a connection without a command pass when it checks whether a checkout is in use, because another Octave can have one open.

**What Octave installs on a runner.** Before an agent starts, the worker installs Node and the adapters into the storage folder, about 1 GB, apart from any Node of the person. Node has the version inside Electron and a fixed checksum. The adapters come from [a lock file](../packages/agent-runner/runtime/package-lock.json) with the versions of this Mac, and the worker applies the same [patches](../patches) as pnpm does here. The name of the installed adapters covers both, so a new patch makes a new folder. A patch has to give exactly the file that it names, or nothing is installed and the run does not start. Each version has its own folder. As soon as a new installation is complete, every version that no agent works with is removed, in all folders that were ever set. See below for what counts. This never touches programs that the person installed. The system needs Linux on x64 or arm64 with glibc 2.28 or later. npm leaves out optional packages without an error, and the builds of Claude Code and Codex are such packages. So the worker makes them required, runs both once, and only then marks the folder as complete. A folder without the mark, also one from before there was a mark, is checked at the next start and replaced when something is missing. When something cannot be installed, the run does not start, the session says what is missing, and the next try goes on from there. When a storage folder is set and not there, nothing is installed anywhere.

**When old programs leave a runner.** Node, the adapters and the runner program stay while an agent works, starts or waits for an answer. The lock of its supervisor says so, or a process that runs from them, and never the record of the run. The record stays until Octave has read it, and any installed version of the runner program can read it. `cli-claude` and `cli-codex` are copied to the current folder. The old ones go once the copy runs and no process uses them, also when somebody started them by hand. A process that hides what it uses keeps these two, because Codex hides itself like that. The privileged end of an SSH login is an exception, since its shell and everything below can be seen. The removal of a checkout keeps the stricter look (`serving_transport`). The core asks for this after a run, when a session is closed and at its start. It asks again after 5 minutes when a runner is away, and after an hour when something keeps an old program. The storage setting names what stays, its size and the reason. Only failed copies and deletions are written down, in `program-problems`. The rest is looked up when somebody asks.

**Tools of the project on a runner.** An implementation gets the Node and the package manager that its repository asks for. Before the setup command and before each run, the worker lets [mise](https://mise.jdx.dev) read the checkout, installs what is missing, and puts the folders of these programs first in the `PATH` of the setup command and the agent. mise itself is not in that `PATH`.

- Versions come only from the files that mise reads: its own, `.node-version`, `.nvmrc`, and `devEngines` and `packageManager` in `package.json`. Its order decides when they differ. Files above the checkout, `volta` and `engines` do not count. Of the tools in a `mise.toml`, only Node, pnpm, Yarn, npm and Bun are installed.
- mise runs in its safe mode (`MISE_SAFE`), so hooks, scripts and templates of a repository do not run. An installation happens in an empty folder.
- mise has a fixed version and checksum (`runnerMise`). It is only downloaded for a repository that can name a version. Everything is in `tools` in the storage folder that is set now, about 600 MB with the first Node and pnpm. The settings and the mise of the person play no part and stay as they are. Nothing in `tools` is removed yet, apart from an older mise.
- One lock covers all installations, so two sessions install the same version once. A tool counts as installed only after it ran once. An interrupted installation is done again.
- The standalone pnpm needs `libatomic.so.1`, which small systems lack. When it does not run, or does not exist for a version, the worker takes the package from npm.
- When something cannot be installed, no setup command and no agent starts. The session names the tool, the version and the reason. Going on without it counts for that version only.
- Codex reads the profile of the person before each command, which would put the Node of the machine first again. With tools of the project it does not (`allow_login_shell`), and the worker gives it the variables of the profile at its start. A command that starts a login shell itself, such as `bash -lc`, still gets what the profile says.

The person can give a started implementation another setup command and run it while no agent works there (`implementation.setup`). It runs in the checkout as it is.

**When an agent refuses to start on a runner.** The program on the runner takes the agent's own answer, or else the last lines of its error output, and [shortens it and hides](../packages/agent-acp/src/start-error.ts) accounts, keys and tokens before it writes the journal. The core saves this with the run (`runs.start_error`), never in the logs, and the session shows it. The message stays and can be sent again. A session counts as lost only when the agent says that it does not have it.

**Versions of these programs.** When Electron gets another Node, or an adapter another version, change `runnerNode` and the lock file as well. A test compares them, and applies each patch with the worker. After a change of `runnerMise`, run `tools/check-runner-tools.ts`.

**Attachments in Ideas.** An idea and the draft of the quick capture name their files in their text, in the same lines as a message. So a discussion that starts from an idea refers to the same stored file, and nothing is copied. After a saved change drops a file, the core looks at every text that can name it, and deletes it in the same step when none does. A deleted idea keeps its files until Ideas closes, because Undo needs them. The start of Octave ends every Undo, and looks at all stored files once more. That also covers an import or a cleanup that was cut off.

**Attachments on a runner.** Before a remote turn starts, the core delivers the files of that message to `.octave/attachments` in the folder where the agent works, the same path as on the Mac. They go in parts of 4 MB with a digest of the whole file. After a lost connection, delivery goes on with what is missing, and the agent sees a file only once it is complete. When a file is gone from the Mac or the runner cannot save it, the turn ends unsent and the session names the file. Files that only earlier messages name are not delivered again. A `.gitignore` in each folder keeps them out of Review and commits.

**Files of a session on its runner.** The file pane shows what a path in a remote session means on the runner, as it is there now. The runner is asked when somebody opens the path, a folder in the tree or a download. An image in a reply loads once it is on the screen, three at a time, and is then saved with its message like a local one. The worker alone decides what belongs to the session: the checkout, and for a Brainstorm also the folder of its agent. It resolves links first and then opens one folder after the other without links, so a change in between leads nowhere else. `.git` stays closed. Text and folder entries come over the shared connection with the limits of a local preview. An image that somebody opens can have 50 MB, and after a warning more for one time. Downloads and large images get a connection of their own. A download arrives in the temporary folder of the profile, and takes the place of the chosen file only after its digest matched. A video plays in pieces of 512 KB from the place that the player asks for. Apart from those images nothing that was read is kept, and a failed read never falls back to a file of the Mac.

**Project access in a remote Brainstorm.** The agent works in `brainstorm-<session>`, beside the project checkout `session-<session>`. Codex can read everything there and write only in its own folder. Claude Code gets a rule that allows reading the checkout and one that denies edits. `--add-dir` would not do, because `acceptEdits` also covers added folders.

Commands that Octave starts keep the caches of npm, pnpm, Yarn, Bun, pip, uv, Poetry and Go modules in the storage folder. Octave never empties them. Cargo, Gradle and Maven keep caches beside settings and passwords, so theirs stay where they are.

**Builds in the sandbox of an agent on a runner.** An implementation gets a private folder `private/<session>` in the storage folder. Both agents start the first `bwrap` in the `PATH` for each command, so the worker puts a program of Octave there, which calls the real one with more mounts:

- `/tmp`, `TMPDIR` and the package caches belong to the session. The caches keep their usual paths, so pnpm does not want to install everything again. They start with what setup commands downloaded, as links into a read-only view, so an installation works without a network. The shared cache gives up its hard links first, because a changed file in a checkout would otherwise change it as well.
- The sockets of the machine and of other sessions are hidden. Only that makes it safe to let commands open sockets, which neither sandbox can tell apart. The program refuses a sandbox that it does not know or that has the network of the machine.
- Codex allows sockets and local ports only together with its network proxy. The proxy allows no address, and commands do not see it, because one refused request would end the whole command.

Without `bwrap` on the machine, the agents work as before, without sockets. A command that the person allows outside the sandbox uses the shared caches, as a setup command does.

**Optional packages of a runner.** Compilers, a virtual display and the libraries of Electron belong to the machine, so only the setup of a runner in Settings offers them. The check looks for the programs and libraries themselves and not for package names, which differ between systems. Projects never offer or install them, and the agent reports the checks that need them as blocked.

**Rebuild from the app.** The installed app knows its checkout from its `package.json`. Rebuild & Restart starts `pnpm update:app` there as a detached process, because it has to outlive the app that it replaces. Both sides meet in `data/update.json`, which holds the phase, process ID and commit. An app that opens in the middle follows the same record. The program removes it after success, and a failure stays there until an app has shown it. A record whose process is gone counts as failed. Copies outside Applications never offer a rebuild.

**Startup.** The core starts in fixed phases, and each one needs the one before it:

| Phase | What happens |
| --- | --- |
| Storage | Opens, checks and upgrades the database. After a start that was cut off, and before an upgrade, SQLite checks the whole file first |
| Services | Connects everything. Constructors start nothing, and no command is taken |
| Recovery | Reconnects each agent that outlived the last Octave, once. Then checkouts are looked at beside each other, each only after its own writer is known. Queues open last |
| Workspace | The window loads and draws the discussions |
| Background | Usage checks, cleanup, memory and anything else that nobody waits for. Each part can fail alone |

A failure in one discussion, checkout or queued message stays there. An agent that cannot be reached keeps its discussion and checkout until its process has let go of its locks. New messages wait meanwhile. If the storage cannot be trusted, startup stops and nothing is sent. Damaged caches start empty and are asked for again. A log that cannot be written is left out.

Only a workspace that a person can use counts as started. A core that takes commands and a window that shows an error do not. `window.ready` and `startup.usable` in the log mean the first, `core.ready` and `window.failed` the others. The [launch watch](../apps/desktop/src/main/startup.ts) gives up after 60 seconds without progress. A later stage or a new step is progress, and the same report again is not. It then ends the core, names the last stage and exits. Agents go on, nothing restarts by itself, and late answers change nothing.

**Recovery.** A supervisor holds a SQLite lock for its lifetime. A new core can replace a missing supervisor. Before each launch it records the attempt and retry deadline. After the first failed launch, retries wait 1, 5 and 30 seconds from the previous launch. The runner must claim the current attempt before it can contact either adapter. Cancellation prevents another claim. Once claimed, the supervisor never sends the same prompt again. The profile log records `runner.start` and `runner.paused` with the run ID and attempt count or reason.

**Background checks.** The core asks Codex for its usage every 3 minutes and Claude Code every 15 minutes, or an hour after a read that failed or was empty. The time counts from the last numbers, wherever they came from, so runners pass theirs on to the core. A check that falls due while a message to the same agent is starting waits until the runner notes in the journal that the message left, or until its start failed. Dialogs reuse a check that found an agent available for 5 minutes. Check again in Settings never does. Before Codex starts, Octave reads the names of the person's MCP servers with `codex mcp list` to turn them off. This runs beside everything else, and Codex does not start when it fails or takes longer than 20 seconds.

**Outages.** The supervisor checks that the provider of the agent can be reached, with a TLS connection and no request, before it starts a runner. It repeats this for as long as it takes, and no agent runs meanwhile. A running agent keeps its turn. Codex says that it lost its connection. Claude Code says nothing, so the session looks for itself after 20 seconds of silence. The limit for silence does not count during an outage or while the computer sleeps.

When a runner ends early, the supervisor first ends whatever is left of its programs, including commands that outlived the agent. It looks for them every second. Then it reads the journal and decides ([recovery.ts](../packages/agent-runner/src/recovery.ts)):

| What the journal shows | What happens |
| --- | --- |
| The end of the reply, or a finished plan followed by the last words | The run is finished. No turn starts |
| The prompt never left | It is sent as it is |
| No sign that the agent got the prompt | Pause |
| An action was cut off, and it could have worked outside the checkout | Pause, and name the action |
| Everything else | Another turn in the same provider session, as part of the same run |

Both adapters call open tools failed when the program below them ends. Such a tool counts as cut off. An action is safe to look at again when it only reads, edits files or is one of a few known local commands ([effects.ts](../packages/agent-acp/src/effects.ts)). Anything unknown pauses. A continuation lists what is finished and asks again for each permission. Pauses between continuations grow to 15 minutes while the connection keeps breaking. An agent that ends three more times although it has a connection is given up.

**Project history.** The History tab lists work with at least one closed session. [One model](../apps/desktop/src/renderer/history/history-model.ts) decides what belongs together and how it ended. The core only adds what the window does not have: [the first message of each session and the matches of a search](../packages/core/src/project-history.ts), over the same text index that agents use. The reader loads pages with `history.get` and keeps them to itself. Nothing of it enters the workspace, so reading changes no session and leaves a compressed discussion compressed.

**Git history.** The Git tab of a project reads commits and branches [in the core](../packages/core/src/commits/commits.ts), without a lock and without hooks. A fetch changes only what Git knows about its remotes. It never asks for a password. It leaves `FETCH_HEAD` alone when it fails, so that file still tells when the last good fetch was. The review of an implementation reads the commits between its start, its branch and its destination there as well, and never fetches. Those of a runner come with the pack that each look at the merge brings, so they need no branch on this Mac.

**Terminals.** Shells and saved commands belong to the main process, not to the core, so a restart of the core leaves them alone. The core only says [where a discussion works](../packages/core/src/terminal-place.ts). A reload or quit ends them with all programs that they started. See [Terminal](terminal.md).

**Queue.** Messages that are written during an outage are stored as `queued` steers. The core sends them one at a time, each as a message of its own after the reply before it. A message with an unknown delivery holds all later ones in its discussion until the person decides. So do a stop and a reply that did not finish.

**Tests.** Temporary launches track their test owner separately from the desktop launcher. Development builds stay available for retries until the profile has no runner journals and a development launch exits. Losing that process or removing the disposable profile ends its runners. Ordinary test teardown closes the profile’s jobs. Restart scenarios close only Electron and reuse the test profile.

## Why start with Electron

[Electron](https://www.electronjs.org/docs/latest/tutorial/process-model) lets us try the existing Grid interactions in a desktop window and use TypeScript across the core, adapters and UI. Proceed directly with Electron. No comparative Tauri build is planned.

| Area | Initial approach |
| --- | --- |
| Desktop | Electron main, isolated preload, React renderer built with Vite |
| Core | TypeScript modules in one utility process, independent of Electron imports |
| Storage | SQLite per profile, versioned migrations, revision files for large outputs |
| Agents | Deterministic fake, then one real [ACP adapter](https://agentclientprotocol.com/protocol/transports) at a time |
| Testing | Vitest for core behavior, Playwright for real Electron flows, packaged launch smoke test |
| Repository | pnpm workspace with small shared contracts |

[Playwright's Electron support](https://playwright.dev/docs/api/class-electron) is experimental. Pin the tested pairing and verify desktop launch, window reopen and cleanup in the first experiment. Keep core scenario tests runnable without Electron.

## Isolation rules for the first launcher

| Boundary | Expected behavior |
| --- | --- |
| Code | Run the checkout's own build. Keep mutable build output and hot reload channels scoped to the worktree or run. Use unique ports where development tooling needs them. |
| Identity | Daily, development and test profiles use separate roots. Derive a stable development ID from the canonical worktree path. Add a unique run ID for each automated test, including simultaneous tests in one checkout. Display the profile and branch in development windows. |
| Desktop state | Create profile directories first. Set Electron userData before taking the instance lock and sessionData before ready. Lock per profile so reopening A focuses A. A second writer to the same database must fail closed. |
| Data | Keep SQLite, migrations, attachments, logs, traces, downloads and screenshots under the selected profile. Fail startup if isolation cannot be established. Never fall back to daily data. |
| Side effects | Seed synthetic projects in temporary directories. Default to fake agents, no inherited provider credentials, no global shortcuts, OS notifications or auto-updates. Use a separate opt-in live test profile and explicit repository scope. Profiles separate state. A process running as the same OS user still needs appropriate filesystem restrictions for untrusted code. |
| Cleanup | Stop only owned child processes. Retain the failing run's sanitized report and reproduction details. Delete only verified disposable test roots. Preserve normal development profiles across restarts. |

See the [Electron app API](https://www.electronjs.org/docs/latest/api/app) for profile paths and single-instance locks. Give each renderer a small typed bridge, validate the sender and payload, and keep Node integration off with context isolation and sandboxing enabled. Generated previews must never receive this bridge. See [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security).

## Electron performance baseline

Run the same offline fixture with one and three desktop instances on the target Mac. Measure total memory across the complete process trees including the core, idle CPU, cold launch to usable history, input latency during streaming and time to rerun an isolated test. Repeat with the same build mode, fixture and viewport. Use these measurements to catch regressions.

[Resize performance](resize-performance.md) covers the frames while a divider moves.

Use [recorded agent sessions and a shared live allowance](agent-testing.md) to make the experiment repeatable without multiplying subscription use by the number of instances.

## Parallel implementation boundaries

    apps/desktop           main, preload, renderer and utility process entry
    packages/core          workspace, storage, runs, permissions and adapters
    packages/contracts     validated commands, events, IDs and error shapes
    tests/scenarios        fake agent, isolated profiles and Electron flows

1. **Launcher and isolation** — open two marked windows from separate worktrees and prove independent storage, locks and cleanup.
2. **Core and persistence** — use a temporary store to test drafts, durable submission IDs and interrupted runs. Store a submission and its run together. An uncertain dispatch after a crash requires reconciliation before another attempt.
3. **UI** — implement Original Grid against a fixture using the same bridge contract. Load history by page and resume after a cursor. Background replies update badges without changing focus.
4. **Agent connection** — test ACP in a temporary project independently of window code. Bind requests to the exact run and live connection. Expire them on agent disconnect. [History replay](https://agentclientprotocol.com/protocol/session-setup) must never execute commands or resend approvals.

Start with a shared scenario describing two discussions, a draft, a delayed update, one permission request and a disconnect. Include profile, discussion and run IDs in bounded diagnostics. Measure committed bytes and paint delays without logging private text.

## First acceptance test

These commands describe the desired developer experience. They are not implemented yet.

    # Worktree A
    pnpm dev --scenario busy-workspace

    # Worktree B, concurrently
    pnpm dev --scenario interrupted-agent

    # Two fresh test profiles in a single checkout
    pnpm test:e2e --scenario parallel-instances

- Use two disposable profiles and a third synthetic stand-in for daily data. Assert distinct roots and unchanged sentinel data in the stand-in. Never use a real personal database for this test.
- Save different drafts under identical project and discussion IDs in A and B. Deliver a pending request to B. Only B can see or answer it.
- Restart B during a streamed response. A must remain interactive with its own draft and uninterrupted stream. B must recover its draft, show an interrupted run and reject the stale request.
- Relaunch A against its existing profile and verify focus returns to A. Close and reopen its window during a run. Verify one run and no duplicated output.
- Quit both instances. Check for orphan processes, active listeners and mixed reports. Rerun concurrently from the same checkout.

## Later

Keep remote workers behind the execution interface. A future always-on coordinator could own remote work when the laptop sleeps. A future phone client would need a deliberately authenticated interface. Neither requires exposing desktop IPC to a network today. Defer Azure, automated scheduling and remote execution until local discussion and handoff work reliably.
