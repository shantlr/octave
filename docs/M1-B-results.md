# M1-B results

Claude Code and Codex answer in Octave through the Agent Client Protocol (ACP). Measured on 25 December 2026 on an Apple M5 Max with macOS, with `claude-agent-acp` 0.119.2 and `codex-acp` 2.17.0. M1-A is merged into this branch.

![Both real agents in one discussion](previews/m1/real-agents.png)

## Try it

    pnpm install
    pnpm dev --agents replay --scenario empty --profile demo   # recorded sessions, no agent and no tokens
    pnpm dev --agents live --scenario empty --profile real     # your subscriptions

| `--agents` | What answers | Uses the subscription |
| --- | --- | --- |
| `samples` (default) | The scripted agent | Never |
| `replay` | Recorded real sessions. "allow", "deny", "long" and "lose" in the first message of a discussion choose the recording | Never |
| `live` | The real agents | Only for a message that a person sends |

In `live`, opening an agent choice starts both agents for a few seconds to read their models. It sends no message and uses no tokens.

## How it fits together

    window ── core ── RoutedConnector ─┬─ scenarios, sample backends ── ScriptedAgent
                                       └─ message of a person ── AcpConnector
                                                                     │  one Session per run
                                               ┌─────────────────────┴──────┐
                                          startAdapter                   replay
                                     process, then agent             recording, no process

`packages/agent-acp` has everything about ACP. What differs between the two agents is in `providers.ts`. An event that Octave does not know keeps its own name and content as `native`. Today it is counted, and not stored or shown.

## What was tested, and with what

| Behavior | Real agent | Recording or fake |
| --- | --- | --- |
| Models and thinking levels | Both | Both |
| Streaming | Both, in the window | Both |
| Stop | Claude Code in the window, Codex from the terminal | Both, in the window |
| Allow and deny | Both, from the terminal | Both, in the window |
| Lost agent | Both, from the terminal | Both, in the window |
| Continue after a restart | Claude Code in the window, Codex from the terminal | Both |
| Hand over to the other agent | Claude Code to Codex, in the window | Unit test |
| Signed out, unclear billing, used-up plan, lost session, time limits | Not provoked | Fake |

135 unit tests and 38 desktop scenarios pass. `pnpm live:desktop` repeats the conversation in a hidden window, with four short messages.

## No accidental requests

- Real agents need `--agents live`. A test profile refuses to start with it.
- Only a message with origin `user` reaches a real agent. Starting, reloading, history and scenarios never do.
- The terminal's provider keys do not reach the agents. Before each message, the agent has to report a subscription account. Anything else ends as `billing-unclear` or `signed-out`.
- When the plan is used up, the run ends, so paid credits do not take over.
- Nothing is sent a second time by itself.
- `pnpm live` and `pnpm live:desktop` share a limit of 30 messages and 1.5 million tokens a day. Messages in the window are not in this count.

## Speed and memory

| | Claude Code, Haiku | Codex, GPT-6 Luna low |
| --- | ---: | ---: |
| Ready for the message | 0.4–0.6 s | 1.4–1.8 s |
| First text | 1.2–2.8 s | 2.5–6.5 s |
| Stop confirmed | about 15 ms | about 9 ms |
| Loss noticed | 11–13 ms | 7–10 ms |
| Program ended | about 14 ms | about 2 s |
| Reading the models | 0.3–3 s | 3–4.5 s |
| Memory while reading the models | 150 MB | 98 MB |

These are single runs, not medians. The loss was measured before the last output was read to its end, which can add up to a second. When an agent is chosen right before sending, both compete, and Claude Code took 1.9 to 2.2 s to be ready. Memory during a long reply was not measured.

With M1-A merged, Octave starts in 281 ms with a footprint of 157 MB, and three instances in 334 ms with 475 MB. M0 had 264 ms and 144 MB, 303 ms and 433 MB. No agent runs while Octave waits.

## Storage and duplicates

`pnpm measure:agents` plays every recording 50 times into a real database.

| Per run | |
| --- | ---: |
| Raw traffic of a live run | 37–71 KB |
| Same run as a cleaned recording | 5–12 KB |
| Added to the database | 0.6–0.8 KB |
| Messages from connector to core | 2–8 |
| Computing time in Octave, without waiting | 3–8 ms, or 24 ms for a stopped reply |

Text is collected for 50 ms before it is stored. The recorded replies are short, so a long reply adds its own length on top.

- Repeated states of a tool and whole repeated messages are dropped. The live runs had one each in Claude Code's allow and deny. With every update sent twice, the result is the same and the repeats are counted.
- **A repeated piece of text cannot be recognized.** ACP does not number the pieces, so two equal ones can both be real. From the connector on, every message has a number.

## Usage

| | Messages | Reported tokens | Not reported |
| --- | ---: | ---: | ---: |
| Claude Code | 15 | 124,464 | 2 |
| Codex | 13 | 173,071 | 3 |

The five without a report were killed on purpose, or were a stopped Codex reply. Claude Code names a value of $0.009 for its runs. That is a list price for comparison, not a bill. A minimal message costs about 7,600 tokens with Claude Code and 12,300 with Codex, because both send their own instructions along. Every tool call adds about the same again.

## Limits by provider

| | Claude Code | Codex |
| --- | --- | --- |
| After Deny | Explains in text | Ends the turn without text, so the run looks stopped |
| Forbidden action | Asks | Its sandbox can block it without asking |
| Usage of a stopped reply | Reported | Missing |
| Cost | List price | Missing |
| Reading files | Through its Read tool. Outside its folder was not tested | **The read-only sandbox can read any file of the user** |
| Disk space | 324 MB | 367 MB |

For both:

- ACP version 2 is a preview. The versions are pinned, and an update needs new recordings.
- They can read, search and use the web. They cannot change files. Each discussion has an empty folder of its own, not a repository.
- Questions with choices from an agent are not supported, and Octave does not claim that they are.
- Personal settings, hooks and MCP servers are not loaded. An earlier trial with them began at about 42,000 tokens.
- Discussions stay in the agents' own history as well. Only the live tests delete theirs.
- Only macOS was tested.

## Problems found and their causes

- **The end of a reply could be lost.** A process can be reported as gone before its last output was read, and the run ended at that moment. A finished reply looked interrupted. Now the output is read to its end first, for at most a second.
- **Opening the agent choice blocked sending.** Every look at the choice marked a working agent as unchecked, for about three seconds with Codex, and Enter did nothing. An agent that worked before now stays usable while it is checked again.
- **A run stopped waiting too early.** With two open requests, one answer set the run to working although the other request was still open. The core now checks for more.
- **An answer could reach another run.** The connector cut a request ID by its length without comparing it. It now looks up the exact ID.
- **The check for a used-up plan did nothing for Codex.** It looked for a name beginning with `plan`, and Codex calls it `codex`.
- **Codex tool titles had full personal paths.** They are shortened before they are stored.

## For M1-A

Merge `jean-claude/add-acp-codex-claude-adapters-VSKA`. It contains the latest M1-A commit, so a merge into M1-A is a fast-forward.

1. Run `pnpm install`. There is a new package.
2. Work on the window with `--agents replay`. It has the recorded timing of both agents, with permission, stop and loss.
3. `Lab.settings` in `tests/support/lab.ts` takes `agents: { mode: "replay", … }`. See `tests/scenarios/agents.spec.ts`.
4. Changed contracts: `activity` has a `tool`, and `native` is new. M1-B adds no migration. The schema is at version 4.
5. New diagnostics: `agent.native`, `adapter.checked` and `adapter.finished`.
6. Open in the window: a text for an agent that is still being checked (it now says "Not available right now"), text for a Codex run that ended after Deny, formatted Markdown in replies, and usage per run.
