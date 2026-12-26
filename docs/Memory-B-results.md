# Memory B results

A message can bring along what earlier discussions settled, and a Knowledge pane shows, corrects and excludes it. The storage is [Memory A](Memory-A-results.md). Most tests and the live test still use a stand-in with sample knowledge.

    your message ──► words ──► MemoryPort.read ──► choose ──┬─► preview in the pane
                                                            └─► the message itself (same code)
    session goes on, nothing changed ────► your message alone
    session goes on, something changed ──► only the change
    something it had read was taken back ► a fresh session, without that in its old messages

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario memory
    pnpm live:memory                      # seven short messages to the real agents, `--rehearse` uses nothing
    node tests/support/memory-demo.ts     # by hand, with sample knowledge and played agents

The demo uses no subscription and deletes its data when you quit.

1. Open "Agent diagnostics" and press "Knowledge". Choose Claude Code below the message field, and write "Redesign the sidebar with History". History comes first in the list. "Exact text" is what the agent will get.
2. Press "Related history". The dropped panel and the proposal to sort by activity are there, and the agent gets neither.
3. Send with ⌘Enter. After the reply, each entry says "The agent has it".
4. In the menu of History, choose "Correct for Octave…", change the words and press ⌘Enter. It says "Changed, goes with your message".
5. Choose "Exclude here" for the discussion order. The pane says that the agent starts fresh. "Undo" takes that back.
6. Open a message below "Sent earlier" to see what it brought.

![For the next reply](previews/memory-b/01-next.png)

More: [related history](previews/memory-b/02-related.png), [a correction](previews/memory-b/03-correct.png), [excluded](previews/memory-b/04-excluded.png), [sent earlier](previews/memory-b/05-earlier.png), [smallest window](previews/memory-b/06-width-760.png).

## How it behaves

| | |
| --- | --- |
| Choice | A correction of something that this discussion was told goes first. Then words shared with the message and the title, then how narrow the scope is. No model. At most 12 new entries and 2,000 characters with labels and quotes. A long entry is skipped whole |
| Never sent as guidance | Tentative, deferred, dropped, replaced and withdrawn entries, and proposals. Open problems have a section of their own |
| Two entries on one topic | The narrower one holds here. The general rule never goes without its exception |
| Decisions of the discussion | Go out once, as before. Knowledge only takes room that they leave in the 12,000 characters |
| Failed delivery | The same knowledge goes out again. The same submission starts nothing twice |
| Correction | A session that goes on gets the new words once. If all corrections together are too long, a fresh session starts. What has no room there follows with the next message, and replies with the old words are left out |
| Decision in a handoff | Carries the ref that a later change or end names |
| Exclusion, undo | A provider keeps its history, so a fresh session starts. Its handoff leaves out the source, every later reply, and messages of yours that say the same, unless you wrote them after the last message that brought it along |
| While the agent works | Nothing is interrupted. It applies from the next reply |
| Approved scope | Stays word for word in front. Knowledge says that it never changes it |
| Other projects | No name, ID or private source reaches the agent or the window |
| Change at the moment of sending | Nothing is saved, everything is looked up again. After three attempts the message is refused and the draft stays |

## With real agents

`pnpm live:memory` on 2026-12-26, with Claude Code Haiku and Codex 6 Luna (Low), in a hidden Octave. Every check passed, with 67,892 tokens, after the merge with main. The same two questions went out four times: where does History go, and what was settled about the order of discussions?

| Step | Agent | Answer |
| --- | --- | --- |
| First message asks what is settled | Claude Code | History below the main navigation, stable order. Nothing about the proposal or the dropped panel |
| History corrected | Claude Code, same session | Above the main navigation. Stable order |
| Order excluded | Claude Code, fresh session | Above the main navigation. "unknown" |
| Switch | Codex | Above the main navigation. "unknown" |
| Exclusion taken back | Codex, same session | Above the main navigation. Stable order |
| New discussion, question below a long quote | Claude Code | "Nobody sees which agents wait for an answer." |
| The decision from its handoff changed | Claude Code, same session | Sorted by name, in place of the earlier "stable order" |

After the merge with Memory A it ran three times, still with the stand-in. Two passed. In the first, Codex failed to start at the switch, before anything was sent, and the cause was not found.

Sending changed for every message, so `pnpm live:desktop` (36,738 tokens) and `pnpm live:steering` (65,484 tokens) ran as well, and passed.

## Limits

- Only a few tests use the real storage. The live test does not yet.
- After an exclusion, every later change of the agent also leaves out replies that came after the fresh start, because nothing records when something was taken back.
- A restart forgets what a session was started without. That can start a session fresh once more than needed.
- Whether a message of yours says the same as an excluded entry is decided by two thirds of its words. Very different words get through.
- An earlier message shows the words of now, marked "Changed since". The contract has no way to read the words of then.
- The list is sorted again when a reply is complete. A menu that is open at that moment closes.
- The width of the pane is forgotten when the window reloads.
- The real agents were tried with short questions and the invented knowledge of the stand-in, not with long discussions.

## With the storage of Memory A

It is connected since 2026-12-26: Octave always has a storage now, so the button is always there. Tests put A and B together in `end-to-end.test.ts` and `memory.spec.ts`. A decision that is saved while a session goes on reaches it with the next message.

Still to do:

1. Run `recall.test.ts`, the other scenarios and `live:memory` with the real storage, then remove `memoryStandIn` and `memoryPort`.
2. A decision that an agent got before knowledge existed is not in its record, so excluding it does not start that session fresh. Handle this for sessions from before the merge.
3. The storage leaves out of `sent` and `manifest` what a discussion may no longer see. Nothing can stop being shared today. Once it can, the session has to start fresh, so the storage must still name it.
4. With capture switched on, a short reference note is added in `#connect`, which is not in "Exact text".
5. A linked project gives no knowledge in the real storage. The stand-in does, so its tests are wider than that.
