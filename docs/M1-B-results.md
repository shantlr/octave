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
- `pnpm live` and `pnpm live:desktop` share a limit of 50 million tokens in 24 hours. It was 30 messages and 1.5 million tokens at first, then 5 million, then 20 million, and then 30 million tokens. Messages in the window are not in this count.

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
- Personal hooks and plugins are turned off, and personal MCP servers do not run. For Codex this was wrong until M1.5-B1, see [below](#personal-mcp-servers-in-codex). An earlier trial with personal settings began at about 42,000 tokens.
- **Codex still reads the rest of the personal settings**, for example its model provider. The personal `~/.codex/AGENTS.md` reaches the model as well, although `project_doc_max_bytes` is 0.
- Discussions stay in the agents' own history as well. Only the live tests delete theirs.
- Only macOS was tested.

## Problems found and their causes

- **The end of a reply could be lost.** A process can be reported as gone before its last output was read, and the run ended at that moment. A finished reply looked interrupted. Now the output is read to its end first, for at most a second.
- **Opening the agent choice blocked sending.** Every look at the choice marked a working agent as unchecked, for about three seconds with Codex, and Enter did nothing. An agent that worked before now stays usable while it is checked again.
- **A run stopped waiting too early.** With two open requests, one answer set the run to working although the other request was still open. The core now checks for more.
- **An answer could reach another run.** The connector cut a request ID by its length without comparing it. It now looks up the exact ID.
- **The check for a used-up plan did nothing for Codex.** It looked for a name beginning with `plan`, and Codex calls it `codex`.
- **Codex tool titles had full personal paths.** They are shortened before they are stored.

## Personal MCP servers in Codex

Corrected on 25 December 2026 with `codex-acp` 2.17.0 and Codex 0.179.0. This document said that they are not loaded. They were.

| Step | When, before the fix | Now |
| --- | --- | --- |
| The server starts | As soon as a session opens, before any message | Never |
| Its tools are read | Right after that | Never |
| Its tools are offered to the model | With the first message | Never |
| A tool runs | When the model calls it. **A tool that calls itself read-only ran without a question**, also in read-only mode. One that says it writes asked first | Refused as `unsupported call` |

**Cause.** Codex puts the settings of a session on top of the personal ones and merges them. Octave did not mention MCP servers, so the personal ones stayed. An empty list changes nothing in a merge. The mode `read-only` did not prevent it either. Codex starts the servers anyway, and believes a tool that calls itself read-only. Claude Code has a setting for this, `strictMcpConfig`. Codex has `--ignore-user-config`, but only for `codex exec` and not for the server that the adapter uses.

**Fix.** Before each start, `packages/agent-acp/src/launch.ts` asks Codex for the names and turns each server off. This takes about 40 ms. When the names cannot be read, Codex does not start.

- The adapter trusts the folder of a session by itself, so the servers of a project are listed too.
- `codex mcp list` contacts every server on the web to ask about signing in. It runs without a network, so they are not contacted.
- Each entry has a placeholder command or address. Without one, Codex refuses to start when the real entry is missing, as with a plugin or a server that was just removed.
- Codex invents a title in a second session, which has only a part of the restrictions. Octave sets a title before the first message, and that prevents it.

A Codex folder of its own (`CODEX_HOME`) would keep all personal settings out, but the sign-in is in that folder. A copy could become invalid when either side renews it. So the personal folder stays, and the subscription was still recognized after the fix, checked without a session or a message.

`packages/agent-acp/test/launch.test.ts` covers this with the real Codex, a temporary home, a harmless server and a model on this computer. Two of its tests run without the fix, to show that the test would notice a server.

**What remains**

- A server that is added between reading the names and opening the session, usually within seconds, still starts. One that is added after that does not.
- Servers that an administrator sets for the whole computer were not tested.
- An update of the adapter or Codex can change any of this. The tests have to pass before the pinned versions change.

## For M1-A

Merge `jean-claude/add-acp-codex-claude-adapters-VSKA`. It contains the latest M1-A commit, so a merge into M1-A is a fast-forward.

1. Run `pnpm install`. There is a new package.
2. Work on the window with `--agents replay`. It has the recorded timing of both agents, with permission, stop and loss.
3. `Lab.settings` in `tests/support/lab.ts` takes `agents: { mode: "replay", … }`. See `tests/scenarios/agents.spec.ts`.
4. Changed contracts: `activity` has a `tool`, and `native` is new. M1-B adds no migration. The schema is at version 4.
5. New diagnostics: `agent.native`, `adapter.checked` and `adapter.finished`.
6. Open in the window: a text for an agent that is still being checked (it now says "Not available right now"), text for a Codex run that ended after Deny, formatted Markdown in replies, and usage per run.
