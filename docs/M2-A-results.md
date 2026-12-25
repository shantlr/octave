# M2-A results

Each project has a place for notes. A note can come from a passage, a tangent or a suggestion, and it can start a discussion. No live agent was used.

    passage ─┐                                   ┌─ discussion ── idea_links ── linked-note pane
    tangent ─┼─ note (ideas) ── idea.start ──────┤                        └──── Handoff, on request
    message ─┘      ▲          discussion, links │
       │            │          and draft in one  └─ message.submit, the ordinary way
       └─ phrase ── suggestion   transaction        accepted: draft cleared. refused: draft stays
          rules     (review)

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario ideas
    pnpm build && pnpm start --profile ideas   # by hand, with the scripted agent

### Walkthrough

Use a new profile name to start again from the beginning.

1. In the project Octave, open "Agent diagnostics". Replace the draft with `Keep the project name visible. At some point we could support voice commands. Maybe group notes by theme later.` and press ⌘Enter. The header shows "2 suggestions".
2. When the reply has ended, type `My unfinished message` without sending it. Click the reply three times to select it, then "Save idea" in the note. "Saved to Ideas." appears, and the draft is still there.
3. Click "2 suggestions". Nothing is selected. Open "Where this was said". Dismiss "Group notes by theme" and click "Undo". Select both, click "Save 2 ideas", then "Open Ideas". There are three notes.
4. Open the note "Noted. …". Under "Where it came from", click "Agent diagnostics". The reply is marked yellow, and the draft is still there.
5. Click "Ideas" and select the notes "Support voice commands." and "Group notes by theme". Click "Discuss selected". One message with both notes goes out.
6. Click "2 linked ideas". Drag the edge of the pane, and change a note. The message that was sent stays as it was.
7. Click "Handoff", then "Add to goal" beside "Support voice commands." Click "Save as…". The goal in the file has this note. The note about the reply is not in the file.
8. Close the discussion from the menu beside its title. Open the menu of the project Octave, then "Ideas". Both notes are there, and "Discussions" shows the closed one with "Reopen". "Start discussion" starts a new one.
9. Open Settings and set the agent to "Ask each time". In Ideas, open a note and click "Start discussion". It says "Not sent yet. Your notes are in the draft."
10. Quit, and run `pnpm start --profile ideas` again. The notes, links and the draft in "New discussion" are there.

![Suggestions with the words they come from](previews/m2/ideas-suggestions.png)

More: [save a passage](previews/m2/ideas-save-passage.png), [back to the source](previews/m2/ideas-back-to-source.png), [several notes](previews/m2/ideas-select-notes.png), [linked note](previews/m2/ideas-linked-note.png), [failed start](previews/m2/ideas-failed-start.png), [handoff](previews/m2/ideas-handoff.png).

## How it behaves

| | |
| --- | --- |
| Saving | While you type. Enter adds a line. An empty new note is not kept |
| Delete | With Undo. The row stays in the database. A suggestion that a saved passage had settled comes back |
| Not saved | The words stay in the window and can be tried again, also after the popover closed. "Discuss selected" sends nothing until they are saved |
| The message | The words of the notes, then "Help me explore this idea." Source passages are not sent |
| Starting twice | Two clicks or a held key send one message. A later start is a new discussion |
| Without an agent | The new discussion opens with the notes in its draft |
| Suggestions | From finished messages of you and the agent, for the home project of the discussion. Fixed rules, no model |
| Same thought again | Adds its passage to a waiting suggestion. A saved or dismissed one does not come back |
| Handoff | Offers the notes that started the discussion. "Add to goal" writes below what is there, and is off when the goal would get too long |

## Limits

- Suggestions know English phrases only, such as "maybe later", "at some point we could" or "park this". Items below a heading such as "Nice to have" are not found.
- "Same thought" compares the words that are left without the phrase. Another wording gives a second suggestion. "Add" does not count, so "add voice commands" and "voice commands" are the same.
- What is selected in a list lasts until the window reloads. So do words that could not be saved.
- A passage that already has a comment cannot be saved as an idea from that comment.
- The composer has a fixed height, so a longer draft has to be scrolled.
- Merging notes and the evidence groups of [the proposal](ideas.md) are not part of this.
- Tested on macOS only.

## For other branches

- The migrations are number 8 and 9, after the one of [M1.7](M1.7-results.md). Profiles that this branch made before had them as 7 and 8, and do not open any more. Another branch that adds a migration has to put its own after them. A profile that ran a number never runs it again, also when its content changed.
- `Core.#change` has one new call that reads messages for suggestions. Delivery of a run and the agent selector are unchanged.
- `useResizableWidth` moved from `sidebar.tsx` to `resize.ts`.
- Most of the code is in `ideas/` in core and in the renderer, and in `ideas.ts` in the contracts.
