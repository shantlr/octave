# Test queue and run times

Full Vitest suites and Electron jobs take numbered tickets in the shared development folder. SQLite holds each waiting ticket open exclusively. The next waiter can reclaim a ticket after its owner exits, including after SIGKILL. A short SQLite transaction serializes ticket allocation, inspection and removal. The head takes the existing run lock before leaving the queue. Adjacent Electron jobs can therefore run together. An older checkout still respects the run lock but can bypass the queue.

The runner logs milliseconds waiting for admission and milliseconds holding the run lock. For Electron the latter includes the build. Vitest acquires the lock in global setup. The check command also reports elapsed time including startup, queueing and teardown. Fast and focused Vitest runs skip the queue. Live checks still use their own ledger.

## Sleep during a run

A Mac on battery sleeps when its lid is closed, also while tests run. Deadlines then pass at once, so tests fail that are fine. An Electron, unit or live test run that this happened to ends with a line that starts with `[sleep]` and says when and for how long. `pnpm check` and `pnpm live:all` repeat it as their last line. Failures of that run don't count, and it has to be repeated. Tests that passed still count, but no time of the run is valid. The notice changes no result, and nothing is repeated by itself.

[test-sleep.ts](../tools/test-sleep.ts) asks macOS for its last sleep, which takes a few milliseconds. Only when that was during the run does it read the power log, for some seconds. A gap in time is never taken for sleep, because load can cause one as well. Sleep before the run or while it waited for its turn does not count. Where macOS does not answer, as in a sandbox or on Linux, there is no notice. A new live test takes part through `live/agents.ts` or `live/sleep.ts`, and a test checks that. `OCTAVE_PLAYED_SLEEP` names a folder with a `sysctl` and a `pmset` that play macOS.

## Electron capacity across checkouts

Each running scenario takes one slot in the shared development folder, including scenarios that open several windows. The pool allows one slot per three available CPU cores and one per 4 GiB of installed memory, using the smaller count rounded down with a minimum of one. These are sizing heuristics. For example, an 18-core Mac with 32 GiB gets six slots and an eight-core Mac with 8 GiB gets two. Each Playwright run still starts at most six workers.

The slot queue is separate from the run queue so a waiting full suite cannot block scenarios belonging to an admitted run. Slot waits count toward the Electron run time but leave the scenario timeout intact. Each scenario holds its slot through cleanup. SQLite releases it if the worker exits. Only checkouts with this change participate in the pool.

## Comparing Electron worker counts

Run `pnpm test:e2e --scenario smoke --scenario failure-report --workers 3` and repeat with `--workers 6`. Reverse the order on the next pair. The requested count can only lower the device and per-run limits. Playwright prints the actual worker count.

The summary counts each passing scenario once, even after a retry. Elapsed time starts before admission and ends when Playwright finishes, including the build and any retries within that invocation. Compare passes per minute with the separate run queue time and longest individual slot wait. Slot waits overlap, so adding them would double count time.

Timeouts count attempts Playwright marks as timed out. An assertion deadline can instead produce a failed assertion. Playwright retries are off by default. When investigating a failure and rerunning manually, measure from the first command to the last passing result and count each verified scenario once across runs. The reporter cannot link separate commands.

## Single checkout

On an 18-core Mac, run twice before and after with the same worker limits (nine Vitest and six Playwright, with only two scenarios selected).

```sh
pnpm check packages/core/test/completion/*.test.ts packages/core/test/worktrees/*.test.ts --scenario worktrees
```

| Elapsed seconds excluding queue | Before | After |
| --- | --- | --- |
| Vitest, ten files | 38.64, 33.35 | 32.39, 29.68 |
| Playwright, two scenarios excluding build | 51.2, 34.6 | 14.8, 9.6 |

Each Vitest run passed 137 tests with one Linux-only skip. Both Electron scenarios passed on every measured run. The two later Electron jobs waited another 43.38 and 56.95 seconds for other worktrees. These are small samples under variable host load. In Vitest's file cache, the five completion files accounted for 121.9 cumulative seconds on the second baseline and 117.2 and 105.4 seconds after. The other five files accounted for 130.5, 131.9 and 116.9 seconds respectively. File times overlap.

The completion fixture configures the Git identity once per pristine seed. Each copy still has its own objects, refs and index. Waiting for the writer release and finished turn avoids a full merge preview for readiness. Waiting only for the writer was insufficient in testing because a late turn ref changed the repository during assertions.

The Electron worktree tests link installed external packages into private dependency directories. Workspace links point inside each disposable checkout. A rebuild, restart, failed build, hot reload and interruption still use real processes. The observation window for an unwanted restart stays in place. The tests still launch separate Electron instances. Sharing a live app or an agent catalog would couple profile, crash or discovery state.

## Mixed workload

Use a disposable source repository with four linked worktrees and independent installs. Reserve the shared test lock around each trial so unrelated runs cannot join the experiment. Give the four runners a common private lock folder. Change admission only in those runners, keeping the queue regression tests on the candidate implementation in every trial.

Start Electron A at zero, a full suite at 650 ms, Electron B at 1,200 ms and Electron C at 2,400 ms. Each Electron job builds and runs the failure-report scenario with two profiles, an actual crash and report assertions. Use the existing 250 ms polling policy for the old lock and 100 ms for the fair queue. Both use nine Vitest workers. For bounded overlap, give each kind its own exclusive slot and use six Vitest workers plus one single-scenario Electron job. Each job has a unique build, profile root and report destination.

Each job cell gives **queued / running** seconds. Total time includes command startup and teardown through the last exit. CPU is the busy fraction of all host CPU time from Node OS counters, so other activity contributes.

| Policy | Electron A | Full suite | Electron B | Electron C | Total s | CPU | Failures / retries |
| --- | --- | --- | --- | --- | ---: | ---: | --- |
| Old 1 | .001 / 2.298 | 4.528 / 62.177 | .002 / 2.748 | .002 / 2.742 | 68.13 | 75% | 0 / 0 |
| Old 2 | .001 / 1.504 | 3.018 / 57.927 | .001 / 1.448 | .001 / 1.435 | 62.15 | 70% | 0 / 0 |
| FIFO 1 | .001 / 1.391 | .615 / 55.518 | 55.819 / 1.585 | 54.493 / 1.555 | 58.96 | 68% | 0 / 0 |
| FIFO 2 | .001 / 1.419 | .712 / 57.639 | 57.906 / 1.648 | 56.598 / 1.662 | 61.20 | 67% | 0 / 0 |
| Bounded 1 | .001 / 1.532 | .006 / 67.928 | .206 / 1.932 | 1.017 / 2.120 | 69.13 | 52% | 0 / 0 |
| Bounded 2 | .001 / 1.582 | .001 / 66.425 | .307 / 2.132 | 1.326 / 2.314 | 67.61 | 50% | 0 / 0 |

Mean batch times were 65.1 seconds for the old lock, 60.1 for FIFO and 68.4 for bounded overlap. Keep the fair queue and the existing worker limits. The full suite can start once A exits. B and C pay for this by waiting through the full suite, then run together. Bounded overlap let those short jobs finish earlier, but the batch took longer in both trials. That comparison includes the cost of reducing the Vitest worker count. A single crash scenario also provides limited evidence about running a six-worker Electron suite alongside integration tests.

Two exploratory runs are excluded. Editing a fixture while crash workers were loading it invalidated a baseline, which was repeated with stable source. The first legacy experiment applied the old policy to the queue regression itself. That check timed out, so the policy under test was separated from the one used to schedule the workload and the trial was repeated.

## Starting the worktree scenarios earlier

Run the worktrees, smoke and failure-report scenarios together with six workers. For the early order, put worktrees in the first Playwright project and everything else in the second, with no dependency between them. The worktree jobs started in the first six slots instead of slots 13 and 14. In normal, early, early, normal order, Playwright took 12.3, 12.8, 17.8 and 13.6 seconds. All 14 tests passed each time. The estimated 14-second saving did not appear in this subset after removing installs. Keep the existing order. The full Electron scenario set was not timed.
