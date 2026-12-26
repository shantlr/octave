# Memory A results · capture and persistence

Agents can report what a person settled while they answer. Octave checks each report against the person's own words, decides who may see it, and keeps it in SQLite. It was tried with the real Claude Code and Codex, see [What was really tried](#what-was-really-tried). Reporting is off by default. The window and the messages come from [Memory B](Memory-B-results.md), which uses this storage.

    person writes ──▶ prompt + reference m-4f…  ──▶ agent ──▶ report_knowledge(items)
                      (the discussion never                       │
                       shows the reference)                       ▼
                                                      waits until the prompt was read
    no tool, cut off or unclear ──▶ gap                           │
          │                                                       ▼
          └─ 5 gaps, 10 quiet minutes, ──▶ one request ──▶  one check  ──▶ immutable revisions ──▶ MemoryPort ──▶ B
             and an allowance              without tools     │    ▲              │
                                                             │    └─ decisions and edits by hand
                                                             └─ refused: a fixed code, no words

## Check it

    pnpm demo:memory                                  # two minutes, scripted, deletes its profile
    pnpm typecheck && pnpm test
    npx vitest run packages/core/test/memory          # the acceptance cases
    npx vitest run packages/agent-acp/test/tool       # real Codex and Claude Code, with models on this computer
    pnpm live:capture --rehearse                       # the live check, played by a script
    pnpm live:capture --topic welcome                  # six short messages, about 160,000 tokens, mostly read from the cache
    pnpm live:capture --gaps                           # one message and one request for its gap, about 10,000 tokens

`pnpm demo:memory` shows, in this order: a doubt about History is only tentative. The later sentence takes its place. The project "Garden" sees nothing. After a restart, another discussion of the project gets both. A correction by hand and its undo each work in one step.

## Switch it on

| | |
| --- | --- |
| Agents may report | `pnpm dev --agents live --memory capture` |
| Also look at gaps again, with requests of their own | add `--memory-tokens 200000`, for any 24 hours. One request gets at most 60,000 |
| Installed app | Agents report nothing there. The Knowledge pane has the decisions that the person wrote down |
| In code | `new Core({ …, memory: { capture: true, reconcile: { tokensPerDay, tokensPerJob } } })` |

Off, prompts are as they were. What was sent to an agent and whether it was read is on record either way, because B needs it.

## How it behaves

| | |
| --- | --- |
| Who can report | Only the session of the run, only while it works. A subagent, another session or a call after the end is refused. The tool reaches no files and allows nothing |
| Waiting | A report counts once the agent has shown that it read the prompt, and no later message is still on its way |
| Refused | Words that are not in the message, words in a quoted passage, a bare "go", a sentence that an agent wrote before, a message that a later unread one could change |
| A short "yes" | Counts only as a comment on a passage, and keeps that passage. "Use npm" counts, because it names what it is about |
| Two points in one sentence | Both are kept. Within one report, only the same statement again is a repeat |
| A request of the Studio | The page and the title that come with it are not the words of the person |
| After an undo or a correction | Older messages cannot bring it back, in whatever words. A later message can |
| What a correction means | Its ref in the message, its ID, its words, or other words for one item of the same subject. Otherwise the agent gets the possible ones with their IDs, and can report again |
| A doubt about something settled | Is kept beside it and changes nothing |
| Decisions written by hand | Stay in their discussion. Agents cannot replace them. An edit through the memory changes both records |
| Personal | Only settled preferences that name no project, path or address |
| Shared | Only if the person named the project in the quoted words, and the statement adds nothing to them. A "not" or a number counts as an addition. Otherwise it stays in the project. Only the project that shared it can replace it, and only for all projects that it holds for |
| Sources | Only discussions of the same home project can read them. Linked projects give and get nothing |
| Undo | One step back. An older item that was replaced does not come back by itself |
| Launch of an implementation | Is no evidence. What the person writes there later can be |
| A mistake in this code | Costs the report, never the reply |

### Requests of their own

They need an allowance, an agent that can work without tools, and quiet. With the subscriptions of today that is Claude Code only. The gaps of a Codex discussion stay on record, and nobody else is asked instead. A request stops when any agent starts to work. It counts with its whole limit before it starts, so a crash cannot give it back. After a crash or a cut connection, it is not sent again. A gap gets two tries at most. Giving way to other work, or ending before anything was sent, is no try: the next one comes ten quiet minutes later, or after the next message. It also waits for the draft of a brief. Items that the person left out of the discussion are not sent. A message over 6,000 characters goes without its middle. A subscription that is used up is left alone.

## For Memory B

`Store.memory` implements the agreed `MemoryPort`. Outside of the store, use `core.knowledge`: its `edit` tells the windows. Inside `#submit`, call `store.memory.stage` in the same change as `addSession` and `addRun`. The event is `{ type: "memory.changed" }`, always the last one of its change.

- A frame also has the current state of everything that the discussion was ever given or has excluded, so `candidates` can contain `withdrawn` and `superseded` items. Filter by `state`.
- A shared item names its projects in `scope.projectIds`. Do not show those.
- `edit` answers `denied` for a second undo, for a shared item seen from a project that only borrows it, and for a correction that names work in a personal or shared item.

A frame from made-up data, as `pnpm demo:memory` prints it:

```json
{
  "version": "c830f0ac2eb11c00e076674d9ed6388d",
  "candidates": [
    { "id": "c93302f8-3637-4e90-86b2-fb2d26f72192", "revision": 2, "scope": { "kind": "project", "projectId": "octave" }, "topic": "History", "kind": "proposal", "state": "superseded", "text": "History may not be needed in the sidebar", "sourceId": "ccec37b6-0c9e-4c51-b2ac-9a2291d7ad7e" },
    { "id": "95e354a5-4c5e-4bd3-ba28-a18a2a8b0060", "revision": 1, "scope": { "kind": "project", "projectId": "octave" }, "topic": "History", "kind": "decision", "state": "active", "text": "Keep History accessible, but less prominent", "sourceId": "f8b368a4-424f-4c93-8627-c565fc8e5ea7" }
  ],
  "excludedIds": [],
  "sent": []
}
```

## What was really tried

| | Codex 2.17.0 adapter | Claude Code 0.119.2 adapter |
| --- | --- | --- |
| Real program, model played on this computer: tool offered in a new and a resumed session, called without a question | yes | yes |
| The same, up to SQLite and a restart | yes | yes |
| Session in Octave refuses other sessions, tools and servers | yes, with a played agent | yes, with a played agent |
| A real model decides what to report (GPT-6 Luna, Haiku) | yes | yes |
| A real request for gaps | cannot, no way to start it without tools | yes |

### Live runs on 2026-12-26

Three made-up topics. Each agent gets something settled together with a doubt, then a correction in the resumed session, then "Go. What is two plus two?". With the final code, after the fixes of the code review, the topic "archive" and one gap request passed every check. "export" and "welcome" passed before those fixes.

| | Claude Code, Haiku | Codex, GPT-6 Luna |
| --- | --- | --- |
| Turn with a report | 18,600 to 30,100 tokens | 27,000 to 41,000 tokens |
| Turn without one | about 10,000 | about 13,800, once 27,900 |
| Request for a gap | about 2,300 | not possible |

All runs together used 1.17 million tokens, mostly read from the cache. Every one reported its usage, and the sessions were deleted.

After the merge with Memory B, "archive" ran three times. Codex passed each time. Claude Code passed twice, and once Haiku called the firm choice a tentative observation, so it was not in force until the correction.

What the live runs changed:

- At first, both agents kept quiet about the decision. The note below the message only named the tool. Now it asks the agent to check the message first.
- Agents name what they correct in their own words, and only the exact ones were accepted. Now one clear match of the same subject is enough, and otherwise the agent is asked.

## Known limits

- An agent that had the tool and finished counts as done, also when it reported nothing. Nobody looks again at what it overlooked. In one of the runs, Haiku put a decision into its note about a doubt, and it was not kept as a decision.
- A report makes its turn about twice as large, because the agent has to be asked once more. Most of that comes from the cache.
- The check proves where words come from, not what they mean. A model that calls a passing remark a decision is believed, if the person really wrote it. That is why undo has to be in the window before this is on by default.
- "Agent words" compares sentences of five words or more. A shorter repetition passes.
- An uncertain message blocks reports about everything before it in that discussion.
- The definition of the tool adds about 2,500 characters to each session, and a reference about 360 to each message. Providers do not report those tokens apart. `core.memoryStatus(discussionId)` has the characters, calls, gaps and requests.
- A correction in the middle of a very long message can be missed by a request for gaps, because that part is left out. The agent at work reads all of it.
- The words that say nothing alone ("the", "with") are English. In another language more statements stay in their project than have to.
- A search that breaks is off until the next start. Decisions, preferences and corrections in force come without it.

## Files

New: `packages/core/src/memory/contract.ts` (unchanged copy), `packages/core/src/memory/capture/` (`migration`, `sql`, `words`, `store`, `ledger`, `proposal`, `check`, `capture`, `reconciler`), `packages/agent-acp/src/tool-server.ts`, `packages/contracts/src/memory.ts`, `packages/agent-acp/live/capture.ts`, `tools/memory-demo.ts`, `packages/core/test/memory/`, `packages/agent-acp/test/tool/`.

Changed in core: `agent.ts` (a tool and a token limit for a run), `core.ts` (hooks outside of `#submit`), `decision-evidence.ts` (`findEvidence` is on its own now), `store.ts`, `migrations.ts` (one more at the end), `diagnostics.ts`. In `agent-acp`: `session.ts`, `connector.ts`, `providers.ts`, `routed.ts`. In the desktop: only the switch, and an event that the window ignores.

The migration comes after the one for the position of permission requests, and is number 16. M4-D also adds one, which goes after it. A development profile that was used with this branch before 2026-12-26 16:30 has them in another order and has to be made again.
