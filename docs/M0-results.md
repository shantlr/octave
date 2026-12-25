# M0 results

Measured on 25 December 2026, on an Apple M5 Max with macOS 26.7.3. The plan is in [M0](M0.md).

**Tested toolchain** — Electron 45.8.2 with Playwright 1.66.1, Node 22.23.2, pnpm 11.25.0. Electron brings Node 24.24.0 and SQLite 3.54.1.

## Acceptance checks

| Check | Result | Test |
| --- | --- | --- |
| A and B from distinct worktrees | Passed with real git worktrees. A was edited, rebuilt and restarted while B kept its process, draft and reply. Hot reload and restarts of `pnpm dev` also stay in their worktree | `worktrees` |
| A and B from one checkout plus a daily stand-in | Passed. Separate folders and processes. A second launch of A ends without opening the database | `parallel-instances` |
| Same discussion ID, different drafts | Passed after reopening both. The stand-in keeps its draft and file | `parallel-instances` |
| Interrupt B during streaming | Passed by killing B's main process. A continues. B shows an interrupted run, sends nothing and refuses the expired request | `parallel-instances` |
| Shut down and repeat | Passed. No process, listener or mixed log after two rounds. Two complete test runs also passed at the same time from one checkout, three repetitions each | `parallel-instances`, `failure-report` |

## Baseline

`pnpm baseline`, median of five rounds, production build, new profiles, hidden windows, all instances started at once.

| Instances | Start to usable window | Memory (RSS) | Memory (footprint) | Processes |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 264 ms | 479 MB | 144 MB | 5 |
| 3 | 303 ms | 1436 MB | 433 MB | 15 |

RSS counts memory that processes share several times. The footprint is what macOS charges to them. Idle CPU was at most 0.2 %. Input latency during streaming and written bytes were not measured.

## Not checked

- **Focus of a visible window.** Tests run hidden so they do not disturb the person at the computer. They prove that a second launch reaches the first instance. The walkthrough covers whether its window comes to the front. That a page reload leaves the focus alone was only checked in the code.
- **Linux and Windows.** Everything ran on macOS only.
- **Packaging.** `pnpm start` runs the production build with the Electron from `node_modules`. There is no signed or packaged app.

## Choices and departures

- **SQLite comes with Node** (`node:sqlite`), so there is no native module to rebuild for each Electron version. Node still calls it experimental.
- **There is no daily profile yet.** Octave refuses to start without a profile from a launcher, so nothing can fall back to daily data.
- **Two guards against a second writer.** The profile lock focuses the open window. If something gets past it, SQLite's exclusive lock refuses the database.
- **Quit stops running work without asking**, and the next start shows it as interrupted. The tray and the question before quitting from the architecture proposal are not built.
- **A window receives the latest 200 entries per discussion.** Paging belongs to the next milestone.
- **macOS writes window preferences of all Electron development apps to one file** (`com.github.Electron.plist`). It has no Octave data. A packaged app gets its own.

## Walkthrough

1. Run `pnpm install`, then `pnpm dev --reset`. A reply builds up under **Passenger types**, then **Run the checkout fixtures** asks for permission and **Needs you** shows 1.
2. While it streams, open **Agent diagnostics** and type. The text and cursor stay where they are, and the OES row shows **Working**.
3. In a second terminal, run `pnpm dev --reset --profile b --scenario interrupted-agent`. The name at the bottom left ends in `-b`. Wait about 14 seconds after its request appears. It turns to **Expired** and the run to **Interrupted**. The first window does not change.
4. Type a different draft in each window. Stop the second one with Ctrl+C and start it again without `--reset`. Its draft is back, and nothing was sent again.
5. Cover the first window with another app and run `pnpm dev` in a third terminal. The first window comes to the front and the new command ends.
