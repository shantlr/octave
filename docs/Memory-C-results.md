# Memory C results

The memory works in the installed app without any setting: agents report what a person settles, and later discussions know it. A new page in the settings turns that off, gives requests in the background an allowance, and shows what they used. The capture is [Memory A](Memory-A-results.md), the use of it [Memory B](Memory-B-results.md).

    Settings › Memory ──► SQLite, for the whole profile, applies at once
      │
      ├─ Remember what I settle ── on ──► the agent may report ──► known in later discussions
      │                         └─ off ─► nothing is asked, and these messages are never read later
      │
      └─ Background requests ──── None ─► messages without a report only wait       (default)
                              └─ 100,000 ─► one request at a time, counted before it starts,
                                            and nothing new once 24 hours have used that much

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario memory
    pnpm live:memory-settings --rehearse             # the live test, played. Uses nothing
    pnpm live:memory-settings                        # five short messages, about 90,000 tokens
    pnpm package:mac && pnpm live:memory-settings --packaged

By hand, with your subscription and a profile of its own: `pnpm dev --agents live --profile memory-c`.

1. Open Settings with ⌘, and choose Memory. The box is ticked, and background requests are "None".
2. In "Agent diagnostics", choose Claude Code or Codex. Write "In this app, exports are always Markdown files. That is settled."
3. After the reply, make another discussion in Octave and open "Knowledge". The rule is there. "Exact text" shows all that goes out around your message, also the note that asks the agent to report.
4. Open Settings › Memory again. It says one report in one reply, one saved.
5. Untick the box and settle something else. The other discussion does not hear of it, also not after ticking the box again.
6. Quit and start again. The choice is still there.

Sample knowledge without any agent: `pnpm dev --scenario project-knowledge --profile knowledge`.

![The settings](previews/memory-c/01-settings.png)

More: [requests with a known and an unknown use](previews/memory-c/02-requests.png), [the exact text](previews/memory-c/03-exact-text.png).

## Settings

| | |
| --- | --- |
| Where | In the database of the profile. A change applies at once, also to a reply under way: a report that comes after switching off is refused, and one that still waits is dropped. The message that is being answered then counts as sent while it was off |
| What stays on | What is known goes along with messages whatever the page says. Leave single entries out in the Knowledge pane |
| Messages while it is off | Are marked, and never read later. Everything from before this version is marked as well, so an update sends no old message anywhere |
| Allowance | 0, or 20,000 to 5,000,000 tokens in any 24 hours. The list offers 50,000 to 1,000,000. One for all discussions |
| One request | Reserves 60,000 tokens, or what is left if that is less, and at least 20,000. When it says what it used, that counts. When it does not, the whole reserve counts |
| Lowering or switching off | Ends the request under way if there is no room for it any more |
| Used up | Waiting messages stay, and go on by themselves once older requests are 24 hours old |
| In code | `new Core({ …, memory: { defaults, reconcile } })`. `defaults` counts only until someone chose in the window. The flags `--memory` and `--memory-tokens` of `pnpm dev` are gone |

Why "None" is the default: these requests use the subscription while nobody looks. Reporting does not need them. It is part of a reply, and no agent says which part, so the page gives counts there and no tokens.

## What Memory B had left open

| Open point | Now |
| --- | --- |
| Real storage in the tests | `FakeMemory`, `memoryStandIn` and `memoryPort` are gone. Every test and `live:memory` use SQLite. The samples are the scenario `project-knowledge` |
| Decisions from before the record | A session from then may have got every older decision of its discussion. Changing one sends the news, and excluding one starts the session fresh, once |
| Something is no longer visible | The storage still names it, so the session starts fresh |
| The note is not in "Exact text" | It is, and so are decisions and messages for a new session. The pane shows both sides of the message, and tests compare them with what the agent got |
| A restart forgets what a session was started without | It is stored |
| Linked projects | Give nothing, in the tests as well |

The window tests run with the memory on, as in the installed app: steering, handoff, briefs and implementation too.

### Faults that the real storage showed

| Fault | Root cause |
| --- | --- |
| Something captured and taken back, before any message had brought it along, did not start its own discussion fresh | The storage named only taken back entries that were sent. The agent knew this one from the message itself |
| "Related history" left out dropped ideas that share no word with the message | The storage returned them only for a search without words. The stand-in always gave all |
| A correction of 501 to 1,000 characters was refused with "cannot be changed from here" | The field allows 1,000, and the storage took the limit for reports, 500 |
| A small allowance was good for one request | Each request reserved 60,000 tokens, whatever was left |
| Escape did nothing right after a click on the box | A field that is disabled while it saves loses the keys. It stays enabled now |

A code review afterwards found four more, each with a test now, except the last:

| Fault | Root cause |
| --- | --- |
| A reply about a message from while it was off could go into a background request | Only the message right before was checked. One sent in the middle of the same reply hid it |
| Switched off and on during a reply, a refused report left its message as done | The end of a reply asked only whether the agent had the tool, not whether it was let through |
| An open settings page kept old numbers and a wrong reason | A skipped request and a new waiting message told no window |
| `live:memory-settings --database` would have deleted the sessions of the copied database from the history of the agents | The cleanup took every session that it found there |

## What was really tried

On 2026-12-26, with Claude Code Haiku and GPT-6 Luna (Low), on the subscription, in hidden windows and profiles that were deleted. Every check passed.

| Test | Tokens |
| --- | --- |
| `live:memory-settings`: both agents report, another discussion knows it, off stays off after a restart | 89,023 |
| The same in the packaged app, as a first installation | 88,983 |
| The same in the packaged app, with a database of the version before | 90,470 |
| `live:memory`, on the real storage for the first time | 117,797 |
| `live:capture`, topic "archive" | 129,630 |
| `live:capture --gaps`, topic "export". The background request itself used 2,311 | 27,987 |
| `live:desktop` | 67,493 |
| `live:steering` | 68,563 |
| `live:handoff` | 123,655 |
| `live:implementation` | 202,135 |

The whole set ran a second time the same evening, with the topic "welcome" for `live:capture` and also `live:brief-desktop`, `live:review` and `live:canvas`: 1.61 million tokens with two repeats. Ten of twelve passed at once. The other two failed on a check of the test and passed after it was made exact:

- `live:implementation`: "If one fails, do not try another way" made Codex skip the second command. The message now says to run both.
- `live:canvas`: A2 was compared with A1 by its words only, so new colors alone would look like no change. That is the likely cause. The first run did not log enough to be sure. It compares styles too now, and logs the result.

In the packaged app, Codex was asked three things at the end. It answered "Markdown", "Main sidebar" and "unknown". The third was settled while the memory was off.

Haiku called one firm choice an "observation" again, in `live:capture`. It was in force and the correction replaced it.

### The packaged app

`--packaged` copies `out/Octave.app` into a temporary folder. The copy gets a start file that moves its data folder and ends if that did not work, before any code of Octave runs. It also has another bundle ID, no visible window and no access to the keychain. All else is the app as it is built. The installed app and the personal database were not opened. The checksums of the database files were the same before and after.

With the older database, its decision was there after the update, its two messages were marked, and none waited to be read.

### Not tried

- A background request in the window with a real agent. It needs ten quiet minutes and a message that no agent could report on. `live:capture --gaps` does it without a window, and a window test shows the numbers from a prepared database.
- The real keychain, and an update of the installed app itself.
- Long real discussions, and days of use.

## Limits

- The allowance stops new requests. The limit of a single request is checked while it runs, from what the agent reports, so one can end a little above it.
- Only Claude Code can work without tools, so messages to Codex without a report wait for ever. The page counts them and says why.
- Agents have to be asked, so each message carries about 360 characters more, and each session about 2,500. A reply with a report is about twice as large, mostly from the cache.
- What an agent overlooks although it had the tool stays overlooked, as in Memory A.
- A session goes on when the memory is switched on again, so an agent can still repeat in a later reply what it heard while it was off. A request in the background can get the end of such a reply. The reply to the message itself stays out.
- The switch is about what people and agents write. What approvals, merges and reverts show ([Memory D](Memory-D-results.md)) is still written down and goes along with messages while it is off.
- In an implementation, a statement leaves its discussion only if its own sentence says that it holds in general, such as "always", "never", "from now on" or "for the whole project", or if it names other projects. "I prefer …" is enough for a preference that holds everywhere. Before, "Use USD here." was sometimes saved for the whole project, because only the agent decided about that. This knows English only. In another language it stays in the discussion.
- "Sent earlier" shows the words of now, marked "Changed since".
- Taking back something in the discussion it came from starts the session fresh. That costs one larger message.
- A session from before the record may start fresh for a decision that it never got. Octave cannot know.
- The width of the pane is still forgotten when the window reloads.

## Still to do

1. Decide about the default allowance after some days of real use. The page shows how many messages wait.
2. The migration of this branch is number 21, after the one of [Memory D](Memory-D-results.md) and the times of runs. A development profile that was used with this branch before that merge has another order and has to be made again.
3. Look at gaps of Codex, once its adapter can start without tools.

## Files

New: `core/src/memory/capture/settings-migration.ts`, `renderer/knowledge/memory-settings.tsx`, `agent-acp/live/memory-settings-desktop.ts`, `tests/support/packaged.ts`, and in `core/test/memory` `records.ts`, `settings.test.ts`, `older-sessions.test.ts`. The stand-in for Claude Code can call a tool now, so `memory.spec.ts` goes from the message to the report and back without a real agent.
