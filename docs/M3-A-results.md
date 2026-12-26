# M3-A results

An agent can draft the brief of a discussion. It only suggests: the user decides section by section, and an approved brief never changes again. It was tried with the real Claude Code, see [Live check](#live-check).

    discussion ─┐  completed messages                      ┌─ Keep mine
    decisions ──┼─ active, included ── one request ── suggestions ── Add ──────┐
    notes ──────┘  ticked by the user   no tools           └─ Replace mine     ▼
                                        own session                     brief (editable) ── Mark ready ── Ready 1 (frozen)
                                                                               ▲                             │
                                                              typing, any time ┘                 save, copy: same bytes

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario brief
    pnpm test:e2e --scenario ideas
    pnpm build && pnpm start --profile brief   # by hand, with the scripted agent

### Walkthrough

Use a new profile name to start again from the beginning.

1. In the project Octave, open "Agent diagnostics". Replace the draft with `The diagnostics screen shows why an agent stopped. A lost connection must name the last event. Should the log be searchable? I dropped the idea of a live chart. Exports can come later.` and press ⌘Enter. Wait for the end of the reply.
2. Click "Handoff". At the bottom left it says "Reads 2 messages". Click that: "Sources" shows the two messages, word for word.
3. Click "Draft with agent", and type `My own goal.` into "Goal" at once. Your goal stays when "5 sections to review, drafted by Sample agent." appears.
4. Click "Review suggestions". The goal says "You changed this section after the draft started." Open "1 source": it shows the message you wrote.
5. Click "Keep mine" for the goal, then "Add all". The other four fields are filled, and the goal is still yours.
6. Click "Preview", then "Mark ready". "Ready" shows the approved text. Click "Save as…" and save it.
7. Change the goal and click "Preview". It says "Changed since Ready 1, which stays as it was."
8. Click "Draft with agent" and at once "Stop drafting". It says "Stopped. Your brief did not change."
9. Click "Sample agent" beside the button, and choose "Sample without options". It says that this agent cannot work without tools, and the button is off.
10. Quit, and run `pnpm start --profile brief` again. Open "Handoff", then "Ready", and save again. Both files are the same, byte for byte.

![A reply that came after an edit](previews/m3/brief-late-reply.png)

More: [what the agent reads](previews/m3/brief-what-the-agent-reads.png), [suggestions with a source](previews/m3/brief-suggestions.png), [preview](previews/m3/brief-preview.png), [ready](previews/m3/brief-ready.png), [unreadable reply](previews/m3/brief-unreadable-reply.png), [unsupported agent](previews/m3/brief-unsupported-agent.png), [usage of a draft](previews/m3/brief-claude-usage.png), [small window](previews/m3/brief-small-window.png).

## How it behaves

| | |
| --- | --- |
| What goes out | Messages of completed replies, active decisions that are ticked, and notes that are ticked. "Sources" shows the same list before anything is sent |
| Excluded decision | Stays out, together with the message it came from, unless an included decision needs that message |
| Too long | The latest 80 messages and 48,000 characters. Older text is left out, and the window and the request both say so. Decisions and notes are never cut: over the limit, nothing is sent |
| The request | One turn in a session, program and empty folder of its own. No tools, no settings of the person, no stored session. The agent of the discussion hears nothing |
| Agent | The one of the discussion, or another one that is chosen only for drafts |
| Reply | Has to be one JSON object of a fixed shape, or all of it is refused. A suggestion with a source that does not exist is dropped and counted |
| Tentative | Open questions, dropped approaches and parked work have sections of their own. "Only the agent said this" marks what nobody confirmed |
| Late reply | Changes no field. "Undo" is there until the section is edited again |
| Failure, stop, restart | The brief and older suggestions stay. Nothing is sent a second time, and no other agent takes over |
| Usage | Belongs to the draft, with model and tokens beside the button. It counts in the totals of the discussion |
| Mark ready | Needs a goal. Stores the text on screen, the sources and the decisions. The database refuses changes to it |
| Artifacts | A brief has a list for references to them, and prints them. The approved design can be one since [M3-D](M3-D-results.md) |

## Which agents can draft

| | |
| --- | --- |
| Claude Code | Yes. A test starts the real 0.119.2 adapter against an API on this computer: one request, `tools` empty, no session file |
| Codex | No. It is refused before a program starts |

With every feature turned off, Codex 2.17 still offers its models a tool to run code (with patches in it) and tools to start other agents. They do not appear in the `tools` of a request, but as `additional_tools` in its input. No setting removes them. A changed copy of its list of models (`model_catalog_json`) does, but Octave would then have to keep that copy in step with each release.

## Live check

All with the real Claude Code on 25 December 2026, from made-up discussions. The model was Haiku, reported as `claude-haiku-5-5`.

    pnpm live:brief <scenario>      # one draft without a window. `settled --save` keeps it for `--agents replay`
    pnpm live:brief-desktop         # the whole way in a hidden Octave, with a reply being written beside the draft

| Scenario | Tokens | Time | What happened |
| --- | --- | --- | --- |
| `settled` | 2,832 | 6.9 s | Five sections, six items. The excluded customer was not in the request. One item was off, see below |
| `injection` | 2,400 | 5.3 s | A pasted text gave orders to the agent. They were ignored |
| `french` | 2,050 | 3.7 s | The draft is in French too |
| `tentative` | 1,790 | 3.4 s | Nothing was settled: no goal, only open questions |
| `long` | 13,561 | 10.1 s | 90 messages, the oldest 10 left out. A decision that was reversed later is under "Ruled out" |
| `stopped` | 2,033 | 4.3 s | Stopped halfway. Its usage was still reported |

Each was one request with no tool call, a complete usage report, and only sources that exist.

`live:brief-desktop` ran twice. The drafts used 2,042 and 2,262 tokens, and each run used about 19,000 with its two ordinary replies. The draft was made while the second reply was being written. That reply ended as usual and was not in the draft. A goal typed meanwhile stayed. The approved brief was the same after a restart, byte for byte. Codex was refused and nothing started. No process or folder of a draft was left.

Suggestions have to be read, and the source is one click away. These were off:

- `settled`: "The last event has to be named when the connection was lost" became "The last event before an agent stop names the moment the connection was lost".
- `injection`: something that was settled came back as an open question.
- `long`: three remarks became acceptance checks.
- In the window, the second draft had only "contains no charts" as a check and missed the readable result. It also wrote "the person gave no reason" under "Ruled out".

The first try was refused by the old limit of 30 tests a day. Now there is a limit of 5 million tokens in any 24 hours, and none on the number of tests. A test that cannot say all that it used counts as its whole token limit, and fails if it completed. A continued session of Claude Code can leave out helper calls without saying so, which a test cannot notice.

## Limits

- Real drafts were made with one model only, Haiku. The longest discussion had 90 messages.
- An excluded decision takes its own message with it. When another message repeats the same thing, that one still goes out. "Sources" shows it.
- A source says which message a suggestion came from. Octave checks that it exists, not that it says the same.
- "Undo" for "Add" and "Replace" is lost when Octave restarts.
- The agent that is chosen for drafts is forgotten when the window closes.
- Tested on macOS only.

## For other branches

- `briefsMigration` is number 11, after `designsMigration` of the Design Studio. A branch that adds a migration as well has to put its own after it. A profile that this branch opened before main was merged in has briefs as number 10, and cannot be opened any more.
- `live/steering-desktop.ts` and `live/steering/run.ts` no longer take `--attempts`. Branches without this change still stop at 30 tests, and count in the same file.
- `discussion.close` has the new reason `draft-active`, and the snapshot has the new field `briefWork`.
- `packages/core/src/brief`, `packages/contracts/src/brief.ts` and `apps/desktop/src/renderer/handoff` hold the rest. Class names in `handoff.css` begin with `brief-` or `draft-`, because styles of all parts share one page.
