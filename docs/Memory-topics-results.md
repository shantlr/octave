# Memory results · rules and topics

Agents get few records, and the right ones. Every record is in one of these groups, and nobody has to sort them.

| Group | What is in it | Who gets it |
| --- | --- | --- |
| Rules | What still holds for a feature that does not exist yet, and preferences for all projects | Every new session |
| Current work | Decisions of a discussion whose briefs are not all finished | That discussion, its threads and implementations. Others when a message has the whole name of the topic |
| Earlier decisions | The same, once every approved brief is merged or dropped, with at least one merged | As above, in full |
| Dropped | The same, when every approved brief was dropped | Only its own discussion. An open problem still counts |
| Replaced | Something newer holds | Nobody |

The group is worked out whenever knowledge is read (`packages/core/src/memory/groups.ts`), from the merges and drops on record (`lifecycle/progress.ts`). A merge or a revert changes no record, asks Git nothing more and sends nothing again. Where the person puts a record by hand, it stays.

## What a message brings

- A topic with up to six records goes along whole. From a bigger one, at most six go in full: those that share the most words with the message, where rare words count more. The name of the topic does not count. Open problems count too, and say when they were reported.
- The rest goes along once as titles, one for each earlier discussion. An agent opens one with `search_knowledge` and its `session`.
- A short follow-up keeps the topic of the message before it. Without a topic, only rules and the decisions of the discussion go along.
- Knowledge has a limit of its own (40,000 characters), so it takes no room from earlier messages and decisions in a new session.

## How a rule comes about

An agent that reports a statement also says whether it would hold for a feature that does not exist yet. In doubt it does not. Octave takes it only when it is settled and was not said "for now" or for one discussion. The same rule in other words replaces the older one, and a decision about one feature never ends a rule.

## Limits

- The words are compared in English. Whether a rule is the same as an older one is found by its ref or by most of its words, so a very different wording can still add a second one.
- Without a plan, two briefs of one discussion are told apart by their titles, once the first one was launched.
- Solved problems still have to be closed, and vague or double records stay as they are.

## Check it

    npx vitest run packages/core/test/memory
    pnpm test:e2e --scenario knowledge-topics --scenario memory
    pnpm live:capture --rules        # `--rehearse` uses nothing
