# M3-D results

A brief can carry the approved design of its discussion, and leaves Octave as a folder that opens anywhere. It was tried with the real Claude Code and Codex, see [Live check](#live-check). The database did not change.

    Design Studio                     Handoff                                Your disk

    A1 ── Approve ──► offered ── tick ──► draft: A1 ── Mark ready ──► Ready 1 ── Export folder… ──► octave-handoff/
                                            │                        text and A1,                   ├─ index.html   which revisions
    B1 ── Approve ──► "You approved B1      │                        never change                   ├─ brief.md     the frozen text
                       since" ── Use B1 ────┘                                                       └─ design.html  A1, without scripts

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario handoff
    pnpm test:e2e --scenario brief
    pnpm test:e2e --scenario studio
    pnpm build && pnpm start --profile handoff   # by hand, with the scripted agent

Pictures of each step: `OCTAVE_SCREENSHOTS=<folder> pnpm test:e2e --scenario handoff`.

### Walkthrough

Use a new profile name to start again from the beginning.

1. Open "Agent diagnostics" in the project Octave. Click "Design Studio", then "Paste HTML". Paste the line below and click "Open preview", then "Approve A1".

        <title>Quiet log</title><style>body{background:#e8f4ee;font:28px system-ui}</style><h1>Quiet log</h1><script>alert(1)</script>

2. Click "Handoff" and type `Show the last events.` into "Goal". Scroll down to "Design". A1 is there with a small picture, and is not ticked. Tick it: the text on the right gets "Artifacts" with A1.
3. Click "Mark ready". "Ready" shows the text and the picture of A1.
4. Change the goal to `Something else.` and press Escape.
5. In the Studio, click the grid at the top left, then "Paste HTML". Paste the line below, choose "New direction on its own", click "Open preview" and then "Approve B1".

        <title>Loud board</title><style>body{background:#ffd9c7;font:28px system-ui}</style><h1>Loud board</h1>

6. Open "Handoff" and scroll to "Design". It says "You approved B1 since. This brief still has A1." Your changed goal is still there. Click "Use B1": only the design changes.
7. Quit, and run `pnpm start --profile handoff` again. Open "Handoff", then "Ready". It is still the first goal, with A1.
8. Click "Export folder…" and choose a place. It says "Saved in the folder octave-handoff". Do it again: the second one is `octave-handoff-2`.
9. Move the folder somewhere else, turn off the network and open `index.html`. "Design" is the green page, and no alert appears. "Brief" is the first text.
10. Click "Export folder…" and then "Cancel". Nothing is said to be saved.
11. Open "Passenger types" and "Handoff". There is no "Design", because this discussion has none. A goal, "Mark ready" and "Export folder…" work as before.

![Another design was approved](previews/m3d/another-approval.png)

More: [design offered](previews/m3d/design-offered.png), [ready](previews/m3d/ready-with-design.png), [exported](previews/m3d/exported.png), [overview in the folder](previews/m3d/overview.png), [design in the folder](previews/m3d/design-of-the-folder.png), [failed export in a small window](previews/m3d/small-window.png), [lost design](previews/m3d/lost-design.png).

## How it behaves

| | |
| --- | --- |
| Reference | The existing `ArtifactReference`: `id` is the direction, `revision` the exact revision, `label` its name such as A1, `kind` is `design`. One design in each brief |
| Who decides | The core, on each save, draft, choice and approval: the same discussion, the right direction and name, and approved at some time. Anything else is refused with `unknown-design` |
| Later approval | Shown beside the design and above "Mark ready". Nothing changes until "Use B1" |
| Older design | A brief that still has A1 can be marked ready after B1 is approved. The window says so first |
| Agent drafts | Pages in messages are replaced by "[HTML left out]", and the instructions that the Studio adds to a message are left out, in the request and in "Sources". Before, a draft sent mockups of replies along as text |
| Export | Only for an approved brief. The core gives the text and names the design, the window makes the safe page, and the main process checks both before it asks for a place |
| Names in the folder | Always the same three. No title or label is part of a name |
| What is there already | A new folder each time, and files are only ever created |
| Failure | What was written is removed. If that fails too, the window names the folder that is left. `index.html` is written last, so a folder with one is complete |
| Design that cannot be read | Nothing is exported, and no place is asked for. The text of the draft can still be edited, but the brief is only marked ready without that design |

## Live check

On 26 December 2026, in a hidden Octave with a made-up idea. 107,011 tokens in seven requests, all of them reported.

    pnpm live:handoff --save <folder>      # `--only claude` or `--only codex` for a part of it

| Request | Agent | Tokens | Time | What came back |
| --- | --- | --- | --- | --- |
| Three directions | Claude Code, Haiku | 17,855 and 17,041 | 36 and 33 s | Three whole pages each time, no script and no outside file |
| Three directions | Codex, gpt-6-luna, low | 17,419 | 93 s | The same |
| A change to A1 | Claude Code, Haiku | 23,818 and 22,516 | 13 and 11 s | One whole page |
| Draft of the brief | Claude Code, Haiku | 4,750 and 3,612 | 13 and 9 s | A usable brief. The agent got 2,401 of 32,651 characters, and 1,514 of 29,464 |

No agent asked for a permission. A1 was approved and included, A2 was approved after the brief was ready, and after a restart the folder still had A1 and opened without a network.

![Three directions by Claude Code](previews/m3d/live-claude-directions.png)

More: [three directions by Codex](previews/m3d/live-codex-directions.png), [design in the folder](previews/m3d/live-design-of-the-folder.png).

The first run found a mistake. "Use a style element for all CSS, no scripts" became an acceptance check, because the Studio writes its request into your message and the draft took it for your words. The request is now left out of what the agent reads, and the second run had nothing of it.

## Limits

- The agent that drafts does not know which design is in the brief. After a talk about A2, its text can describe A2 while the brief has A1.
- The main process checks that a page begins with the policy of the Studio, which stops scripts and outside files. It does not compare the page with the design, because the clean-up needs the parser of a window.
- Pages are recognized as HTML blocks and as documents that start with `<!doctype html>` or `<html>`. One without `</html>` ends at its last line with a tag, so text of the page below that line goes to the agent. A loose piece of HTML in a sentence still goes to the agent, and so does one in a decision or in a note that you tick.
- "Save as…" and "Copy Markdown" have the text only. It names the design by its IDs.
- The system dialog itself was replaced in the tests. Tested on macOS only.

## For other branches

- No migration. `brief.save`, `brief.draft`, `brief.choose` and `brief.approve` can answer `unknown-design`.
- New: `briefs.bundle(revisionId)` gives an approved brief with its design, and `briefs.exportFolder` writes it. `main/handoff-folder.ts` has the files.
- `fencedHtml` moved from the Studio to the contracts, because the core needs it too.
