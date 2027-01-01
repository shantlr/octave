# Memory results · relevance, wording and solved problems

A message now brings knowledge that has to do with it, or none. A remembered choice says what was chosen. A problem ends when the person says so.

[Rules and topics](Memory-topics-results.md) has replaced how decisions, rules and problems are chosen. What is below about words still holds for the outcomes of earlier work.

## What goes along with a message

Octave still asks no model for this. It reads what a message is about (`packages/core/src/memory/recall/terms.ts`) and compares that with the records (`select.ts`).

| Words | Effect |
| --- | --- |
| The subject, such as "knowledge" or "merge destination" | One of them connects a record with the message. A long message needs a topic or two words |
| What is asked for, such as "review" or "improve", and common words such as "project" or "pane" | Only rank records that are connected already |
| "the review", "review pane" | A name, so it is a subject. The pane needs both words |
| The name of the project | Ignored |
| A follow-up, such as "yep, let's improve those" | Stays with the last message of the person that had a subject, and with the title |

These go along whatever the message is about: decisions of the discussion itself, preferences for all projects, corrections, what took the place of something the agent knows, and narrower exceptions to a rule it knows. A session that starts in the middle of a discussion looks at the latest messages of the person.

Approvals and implementations have a section of their own, which says that an approval proves nothing about shipping. At most two go along, after the rules. A question about earlier work, such as "What did we ship last week?", gets up to six, first, also of dropped work.

## What a statement has to say

"Use the first mockup" means nothing to the next discussion. Octave keeps such a choice as not settled and asks the agent to say the behavior or the exact words. A clear statement from the same words of the person takes its place. When the person only names a suggestion, such as "the first one", the statement must rest on the latest replies. Otherwise it is not settled either, and no agent gets it.

## When a problem ends

An agent can report a problem as solved, with the words of the person. Octave checks that they say so. A plan, a wish, a question or an approval does not. The problem then stands under "Related history" as "Solved", and "Undo last change" opens it again. A decision about a problem no longer ends it. The new state needs one migration, which keeps every revision.

## Limits

- The words are compared in English, with four small groups of words for the same thing, such as "sidebar" and "navigation". A rule in other words is not found.
- Records from before stay as they are, also vague ones. Tidying them up belongs to Octies.
- A mockup that no reply describes cannot back a statement about "the first one", so that choice stays unsettled until the person says it in words.
- A merge does not end a problem by itself, because one discussion can have several problems and its brief only some of them.

## Check it

    npx vitest run packages/core/test/memory
    pnpm test:e2e --scenario memory
    pnpm live:capture --quality      # `--rehearse` uses nothing
