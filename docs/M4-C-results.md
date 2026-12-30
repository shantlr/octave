# M4-C results

> The terminal is part of Octave now, with several shells and saved commands. See [Terminal](terminal.md) for how it works today. This page keeps what M4-C found. Its "Open in…" became [Open in an editor](open-in.md), without Finder and Terminal, and its test host is gone.

Each implementation can have a terminal in its own checkout, and its checkout can be opened in Finder, Terminal or an installed editor. The module runs in a test host with real checkouts of M4-A. Octave itself does not show it yet, because M4-B owns the implementations and the wiring.

    page                          main process                          system
    ────                          ────────────                          ──────
    Terminal (T) ─ discussion ──▶ resolveImplementationWorkspace        checkout A ── shell A ── programs
                                     │ ready + checked again ─────────▶
    drawn screen ◀── output ───── Terminals: one shell and one          checkout B ── shell B ── programs
                                  screen in memory per implementation
    Open in… (O) ─ app name ────▶ ExternalApps ── /usr/bin/open ──────▶ Finder, Terminal, editors

The page names a discussion and a known app. It never names a path or a program.

## Check it

    pnpm install
    pnpm typecheck && pnpm test
    pnpm exec vitest run apps/desktop/test/terminal      # real shells and checkouts, without a window
    pnpm test:e2e --scenario terminal                    # the walkthrough below, hidden, with launches written down only
    node --disable-warning=ExperimentalWarning apps/desktop/test/terminal-host/run.ts   # by hand, with your own shell

### Walkthrough

The last command makes a throwaway repository with two checkouts, prints their places and opens a window. Quitting deletes everything. It opens real apps. With `--fake-apps`, nothing opens.

1. Press T. The terminal opens at the right and has the keyboard. Type `pwd`. It is the "Discount" folder that the command printed.
2. Type `for i in (seq 100); echo $i; sleep 1; end` (fish) or `for i in $(seq 100); do echo $i; sleep 1; done` (zsh, bash).
3. Click "Add tax", then "Terminal". `pwd` is the other folder, and there are no numbers.
4. Click "Add a discount". The numbers went on. Press Ctrl+C. They stop.
5. Drag the line at the left of the terminal. Text fits the new width.
6. Type words with T and O in the terminal and in the message. They are only letters there. Click the title, and press T. The terminal hides.
7. Press O. Choose an app with the arrows and Enter. It opens the checkout, not the original.
8. Press T, and start `sleep 500`. Choose "Clean up checkout…" in the "…" menu. It asks first, because `sleep` runs. Choose "Stop and clean up". The checkout is gone, and "New terminal" is refused.
9. In "Add tax", type `exit`. "The shell ended." stays until you click "New terminal".
10. Start `sleep 500` and press ⌘Q. It asks again.

![Back in the first terminal](previews/m4c/03-back-to-discount.png)

More: [first](previews/m4c/01-discount.png) and [second checkout](previews/m4c/02-tax.png), [interrupted](previews/m4c/04-interrupted.png), [Open in](previews/m4c/05-open-in.png), [overflow menu](previews/m4c/06-overflow-menu.png), [missing checkout](previews/m4c/07-missing-checkout.png), [cleaned up](previews/m4c/08-cleaned-up.png), [ended](previews/m4c/09-ended.png).

## How it behaves

| | |
| --- | --- |
| Shell | The login shell of the account, started in `binding.path`. It gets the person's variables without those of Octave, Electron, npm and Git |
| Switching | Takes only the view away. The shell, its programs and a half-typed command stay. The screen comes back with colors, up to 5000 lines and programs such as vim |
| Fast output | A program waits when the page cannot follow, as in any slow terminal. Ctrl+C still reaches it. It does not wait for a window that is minimized or covered. The screen is drawn again afterwards |
| Typing at once | What is typed while the checkout is still being checked reaches the shell |
| Before a start | The host resolves the binding. The module then checks again that the folder is a linked checkout of that repository on that branch. The original never passes |
| Checkout not in order | No new shell. A shell that already runs there stays usable and shows the reason, for example during a rebase, which has no branch |
| Folder replaced | The old shell is not shown as if it were in the new folder. The person can stop it |
| End of a shell | Is shown with its code. Only "New terminal" starts another one |
| Stopping | Hang-up, then a request to end, then a kill, 1.5 s apart, for the shell, its descendants, what is attached to its terminal and what these start while they are stopped. If something cannot be stopped, as with `sudo`, the cleanup does not go on. A process is known by its number and start time, so a number that is used again is safe |
| Octave killed | The system closes the terminals, and the shells end. Nothing is found again at the next start |
| Privacy | Output lives in memory. Diagnostics get only fixed words. A test searches all files of the profile, the transcripts and the output of the app for what was typed and printed |
| T and O | Only outside of fields, lists, dialogs and the terminal, and without modifier keys. Tooltips and the menu show them |
| Open in | Known apps in `/Applications` and `~/Applications` with the right bundle ID. Looked up at each opening and again at each launch |

Known apps: Finder, Terminal, Visual Studio Code, Cursor, Windsurf, Zed, Sublime Text, IntelliJ IDEA, WebStorm, Android Studio, Xcode.

## Native module and packaging

`node-pty` 1.1.0 is the only native part. The rest is xterm.js.

- **No rebuild for Electron.** It uses Node-API, and the package has builds for macOS on Apple and Intel processors. `electron-rebuild` is not needed.
- **`pnpm-workspace.yaml` allows its install script.** Without that, `pnpm install` fails. On macOS it only finds the builds. On Linux it compiles, which needs Python and a C++ compiler. That was not tried.
- **Its `spawn-helper` comes without the right to run**, and every shell would fail with `posix_spawnp failed`. The module sets the right before the first shell. A packaged app can be read-only, so set it before signing.
- **Bundling:** `node-pty` must stay external, beside `electron`. A packaged app must unpack it from the archive (`asarUnpack: ["**/node_modules/node-pty/**"]`) and sign `pty.node` and `spawn-helper`. Leave out its Windows builds, which are 58 of 62 MB. There is no packaged Octave yet, so packaging is not tried.

## For M4-B

A working example is in `apps/desktop/test/terminal-host`: `implementation.ts` has the resolver and the cleanup, `main.ts` the main process with the quit question, and `page/main.tsx` the header and the pane.

1. In `tools/build.ts`, `external: ["electron", "node-pty"]`.
2. In `main.ts`. The core has the implementations, so the resolver asks it with a message:

        const resolve = async (discussionId: string): Promise<ImplementationWorkspace> => {
          const workspace = await core.resolveImplementationWorkspace(discussionId);
          if (workspace.status === "ready") return { status: "ready", binding: workspace.binding };
          return { status: "unavailable", code: "code" in workspace ? workspace.code : workspace.reason, message: "message" in workspace ? workspace.message : "There is no checkout yet.", implementationId };
        };
        const terminals = new Terminals({ resolve, record });
        const apps = new ExternalApps({ resolve, record });
        registerTerminalIpc({ ipcMain, terminals, apps, isTrusted: (event) => isTrustedSender(event, window, pageAddress(launch)) });

   `implementationId` is that of the discussion, also when its checkout is blocked. `blocked` does not carry it in M4-B yet. Without it, a terminal in the middle of a rebase cannot be shown again.

   This follows the types in M4-B's folder on 2026-12-26, before its commit. Only the message to the core is missing there.
3. In the preload script, `contextBridge.exposeInMainWorld("octaveTerminal", createTerminalBridge(ipcRenderer))`.
4. In the header: `TerminalButton`, `OpenInItem` inside "Discussion menu", `OpenInMenu` beside it, and `useTerminalShortcuts`. Only for a discussion with an implementation.
5. Beside the conversation: `TerminalPane` with the discussion as its key. It fits `useDiscussionPanes` as a third pane. Its width needs a place to be saved.
6. When quitting: `inUse()` for the question, and `await terminals.close()` before the core stops. `hasRunning()` answers at once.
7. Before `worktrees.cleanup`, also when it runs in the core:

        const use = await terminals.useOf(key);               // null, or { foreground, background }
        const release = await terminals.holdClosed(key);      // after the person agreed. Stops it, and none can open
        try { await worktrees.cleanup(key); } finally { release(); }

   An idle shell also blocks the cleanup of M4-A (`process-inside`), so this is always needed.
8. Give `unavailable` words for a person. Those of M4-A have long paths and names of calls.

Changed outside of the terminal's own folders: dependencies in `apps/desktop/package.json` with the lockfile, `allowBuilds` in `pnpm-workspace.yaml`, the export `./terminal` in `packages/contracts/package.json`, the page of the test host in both `tsconfig.json`, and the scenario's name in the README.

## Found on the way

| Problem | Root cause |
| --- | --- |
| fish waited 2 s at its start and printed a warning | Shells ask the terminal what it can do. While a view was on its way, neither the view nor the screen in memory answered |
| A view that was hidden while it opened could stop the output for good | The check of the checkout takes time, and the view was attached after it had gone |
| O opened the list without giving it the keyboard, at times | The focus was set in the next frame, which can come before React has drawn the apps |
| The typecheck of an unrelated test failed | The types of `@xterm/addon-serialize` bring those of the browser into code without a page. They now stay behind `serialize-addon.d.ts` |

A code review then found nine more, all fixed:

| Problem | Root cause |
| --- | --- |
| The first letters after T were lost | They arrived before the checkout was checked, when no shell belonged to the view |
| A stop reported success although a program ran | It waited only for the programs of its first list. One that a trap of the shell starts is new, and has lost its parent and terminal |
| A program with `sudo` counted as ended | "Not allowed to signal it" was read as "it is gone" |
| A build crawled while the window was minimized | It waited for a page that the system draws very rarely then |
| "Stop terminal" did nothing in a second discussion | The shell was looked up by who had opened it, not by its implementation |
| vim lost its mouse and scrolling after a switch | The serializer of xterm.js does not save them, nor a hidden cursor |
| A new implementation could show the old one's shell | While a checkout was not ready, the last shell of the discussion was taken |
| Stray characters after a switch | The screen was taken in the middle of a control sequence |
| The list of apps could open on another discussion | It checked that a list was there after the wait, not that it was the same one |

## Live

    node --disable-warning=ExperimentalWarning packages/agent-acp/live/terminal.ts --rehearse   # a script plays the agents
    node --disable-warning=ExperimentalWarning packages/agent-acp/live/terminal.ts --live       # uses your subscription

Ran once on 2026-12-26 with Claude Code (Haiku, 42,175 tokens) and Codex (Luna, 57,143 tokens), at the same time, each in its own checkout with a fish terminal and a server that a person had started there.

| Question | Answer |
| --- | --- |
| Does stopping the terminal disturb the agent? | No. It was stopped in the middle of the agent's command. The server ended, the command went on, and the agent made its commit |
| Does the end of the agent disturb the terminal? | No. A new terminal outlived it and showed its commit |
| Does the agent learn what the terminal printed? | No. It is neither in the events nor in the transcripts that the agents keep themselves |
| Does the cleanup work afterwards? | Yes, for both. The original stayed the same |

By hand-written script, in the real window with fish: typing at once, vim with its mouse after a switch, and 200,000 lines. Terminal and Visual Studio Code opened with the checkout as their folder, and Terminal's shell had no variable of Octave. Finder was started without an error, but the test could not ask it which folder it showed. The other apps were not started.

## Limits

- With the keyboard in the terminal, there is no key to leave it, because every key belongs to the shell. Click outside, or on the button.
- One terminal per implementation, and one view of it at a time.
- Going to another discussion loses the scroll position and the selection, not the text.
- After a normal `exit`, programs that the person left in the background go on, as in Terminal. If one is in the checkout, M4-A refuses the cleanup.
- A program that leaves both the terminal and its parents, such as a daemon, is not found or stopped.
- A program of macOS itself, such as `sleep`, that a trap starts in the moment of the stop is not found, because the system hides where it comes from.
- Mouse clicks do not reach programs that use the old way to report them, without SGR.
- Some shells keep a helper program. It counts as `background`, so a question can come although nothing important runs.
- An end that takes longer than 1.5 s after the hang-up gets stronger signals, so a slow server may not finish its own cleanup.
- Links in the terminal do nothing.
- Prompt icons need a Nerd Font that is installed.
- Tried on macOS only. Open in offers nothing on other systems. On Linux, the window menu's own Ctrl shortcuts would take keys from the shell.
