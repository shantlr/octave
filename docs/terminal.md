# Terminal

Every discussion and every implementation has a terminal in a pane at the right. It holds shells and saved commands in one line above the output. A discussion works in the person's own project folder, and an implementation in its own checkout.

    window                          main process                          core
    ──────                          ────────────                          ────
    TerminalButton, RunMenu ──────▶ Terminals ── terminal.place ────────▶ which folder, branch and names
    TabLine, TerminalScreen ◀────── one space for each discussion
    TerminalSign (sidebar)          and repository, with its tabs
                                       │
                                       ├── SavedCommands   terminal-commands.json
                                       ├── Ledger          what runs, for the next start after a crash
                                       └── keeper ── shell or command ── programs

The page names a discussion, a repository and a saved command. It never names a folder. What is typed and printed goes over a channel of its own and is neither saved nor logged.

| Part | Where |
| --- | --- |
| Types, limits and checks of what the page sends | [contracts/terminal.ts](../packages/contracts/src/terminal.ts) |
| Shells, commands, ports and their end | [main/terminal](../apps/desktop/src/main/terminal/terminals.ts) |
| Questions before quitting and cleaning up | [terminal-host.ts](../apps/desktop/src/main/terminal-host.ts) |
| Pane, line, Run menu, dialogs | [renderer/terminal](../apps/desktop/src/renderer/terminal/store.ts) |
| Motion of the line | [use-line-motion.ts](../apps/desktop/src/renderer/terminal/use-line-motion.ts) |

## Rules

| | |
| --- | --- |
| Shell | The login shell of the account, with the person's variables and without those of Octave, Electron, npm and Git |
| Saved command | Belongs to a repository. It runs in the same shell with `-l -i -c`, so it has the same path and version managers. The terminal stays when it ends |
| Port | With "Pass the port", Octave looks whether the port is free, asks if not, and sets the variable. Without it, Octave checks nothing and only shows the port |
| Restart | Keeps the port, also a random one, and starts the output anew |
| Variables | Stay in the profile. The output and the preview show only their names |
| Running | A command until everything that it started has ended. A shell only while a program runs in it |
| Opening and closing a tab | A new tab widens in from the right in 180 ms, and the gap of a closed one folds shut in 220 ms. The highlight changes in place. What is there when the pane opens or the repository changes does not move. Reduced motion turns all of it off |
| Right after a close | Until the tabs have settled, Stop and Restart ignore the pointer, so a double click on × cannot end what moves under it. This also holds with reduced motion. The keyboard and × keep working |
| Another tab in front | Its output fades in once its text is drawn, or after a second without any. It has the keyboard from the start |
| Hiding, another pane, another discussion, a closed window | Take only the view away |
| Cmd+K, on macOS only | Clears the output and the scrollback while the terminal has the keyboard. The whole prompt and a half-typed command stay. While a program runs, its current line stays and it gets no key. A program in full screen keeps everything |
| Escape | Goes to the program while the terminal has the keyboard. From anywhere else it hides the pane, as with every right pane. During a drag it only puts the tab back |
| Reload, Rebuild & Restart, closing the discussion | End everything at once, without a question |
| Merging with "Remove the worktree after a merge" | Ends everything in that terminal, without a question. A merge that keeps the worktree leaves it running |
| Quitting, removing a checkout by hand | Ask first when a program runs |

## Clearing

Only the shell knows how many lines its prompt has. When it waits for a command, it gets Ctrl+L and draws the prompt and the typed text again. The process list says whether the shell has the keyboard, and the mode of the terminal says whether it is editing a line, because `read` in a function would take the key as its input.

In every other case, and when the shell does not answer, Octave keeps the line with the cursor and removes the rest. Both ways are control sequences in the output, so the view and the copy in the main process clear at the same place.

## Ending programs

A program is found by its parents, by its terminal, by the variable `OCTAVE_TERMINAL_ID`, and by a terminal that it still holds open. It is known by its number together with its start time, so a number that is used again is safe. It gets a hang-up, then a request to end, then a kill. What still runs after that, such as a program with `sudo`, is named to the person.

The ledger is a file with what runs. After a crash or a forced quit, the next start ends what is left from it, and only what still has the same number and start time.

An app with a window of its own that was opened from a shell, such as an editor with `code .`, is the person's and stays.

## Limits

- macOS hides the variables of its own programs, such as `perl`. One of them that leaves its parent, its session and its terminal all at once cannot be recognized.
- Suggestions come only from `package.json`.
- Prompt icons need a Nerd Font that is installed.
- After Cmd+K, only the last line of a prompt stays in vi mode of bash, in a shell that was started from another shell or over `ssh`, and where Ctrl+L has another use.
- Tried on macOS only.
- `pnpm update:app` refuses to run in a terminal of Octave, because it would end together with the app that it replaces. Use Rebuild & Restart.

## Check it

    pnpm check --scenario terminal
    pnpm exec vitest run apps/desktop/test/terminal apps/desktop/test/renderer/terminal.test.ts
    node --disable-warning=ExperimentalWarning packages/agent-acp/live/terminal.ts --rehearse
