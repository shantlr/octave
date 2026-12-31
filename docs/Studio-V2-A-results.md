# Design Studio V2-A results

> Changed later: a [map of the whole feature](discussion-instructions.md#map-and-review) took the place of the canvas.
>
> Changed later: the canvas shows each flow with its screens in order, and revisions and alternatives beneath their step. The rows, "Current" and "Branch" on the card described here are gone.
>
> Changed later: replies no longer offer their HTML as designs. Agents write [Studio files](discussion-instructions.md#studio-files), which appear by themselves. The steps below that open a design from a reply describe the earlier behavior.

The Studio has a canvas: every revision of a discussion, and where each one came from. It takes the place of the grid. It was also tried with [real agents](#live-check).

    ┌──────────────── Canvas ────────────────┐
    │  A1 ✓ Approved ──▶ A2                  │ ──V──▶  Preview of the
    │  │                                     │         current revision
    │  └─▶ From A1                           │ ◀──V──
    │      D1 ──────────▶ D2                 │
    │  B1                                    │   a card opens its exact Preview
    │  C1                                    │
    └────────────────────────────────────────┘

The first version had one card for each direction, with arrows for its revisions, and kept the grid. Patrick changed both after trying it: a branch from A3 hung from a card that showed A1, and the grid had nothing that the canvas does not show.

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario canvas
    pnpm test:e2e --scenario studio
    pnpm build && pnpm start --profile canvas   # by hand, with the scripted agent

Pictures of each step: `OCTAVE_SCREENSHOTS=<folder> pnpm test:e2e --scenario canvas`.

### Walkthrough

1. Open "Agent diagnostics", click "Design Studio" and "Ask for three directions". Press ⌘Enter. When the reply has ended, click "Open 3 as directions". The canvas has A1, B1 and C1 below each other.
2. Click A1 and then "Approve A1". A1 now stands above the message. Type `Change the mockup to warmer colors`, press ⌘Enter, and open A2 below the reply.
3. Click an empty part of the discussion, so that you are not typing, and press V. A2 stands to the right of A1. A1 says "Approved", and A2 has the purple edge.
4. Click "Branch A1". D1 appears below A1 with "From A1" and gets the purple edge.
5. Drag with the pointer on a picture. The canvas follows and nothing opens. Click the picture: its preview opens. Press V: the canvas is where you left it.
6. Pinch on the trackpad with the pointer on a card. That card stays under the pointer. Try two fingers, `+`, `-`, `0` and "Current".
7. Click + at the top. "Ask for three directions" and "Paste HTML…" are there.
8. Type `v0+-` in the message. It is only text.
9. Make the window as small as it gets, and pull the divider. What was in the middle stays in the middle.

![A branch from A1](previews/v2a/branch.png)

More: [canvas](previews/v2a/canvas.png), [40 directions](previews/v2a/many.png), [760 × 480](previews/v2a/small.png), [40 directions at 760 × 480](previews/v2a/small-all.png), [narrowest pane](previews/v2a/narrowest.png), [preview in the narrowest pane](previews/v2a/preview-narrowest.png).

## How it behaves

| | |
| --- | --- |
| Rows | One row for each direction, its revisions from left to right. A new revision moves nothing. A branch stands below its exact source, and never moves the row it comes from |
| Lines | An arrow to the next revision, and one from the source to its branch. No line crosses a card. A revision that was made from an older one says "From A1" instead of having an arrow |
| Card | A picture, the name and a title of up to two lines. "Approved" is on exactly the approved revision |
| Purple edge | The revision the next change starts from. "Current" returns to it. Looking around never changes it |
| Branch | From exactly the revision on the card. A double click makes one. The copy becomes the current revision |
| When it opens | With V or "Canvas", and by itself where the grid did: after "Open 3 as directions", and when a discussion has several directions |
| First look | Everything, if the names can be read (50% or more). Otherwise the current card at 75% |
| Zoom | 20% to 200%. "Fit all" can go lower. It stays fitted when the pane changes, until you move |
| Memory | Each discussion keeps its place and zoom until the window reloads |
| Pictures | Only cards on screen have one, at most 24, those in the middle first. The others show their name. Each is the existing sandboxed preview, inert and without the focus |
| Keyboard | V, `0`, `+`, `-`. Tab brings hidden cards into view. After a branch, the focus is on the copy. Keys are ignored in fields, during composition, with a dialog or menu open, and while a preview has the focus |

## Live check

On 26 December 2026, in a hidden Octave with a made-up idea. 138,671 tokens in six requests, all of them reported.

    pnpm live:canvas --rehearse            # the same with the scripted agent, uses nothing
    pnpm live:canvas --save <folder>       # `--only claude` or `--only codex` for half of it

| Request | Claude Code, Haiku | Codex, gpt-6-luna, low |
| --- | --- | --- |
| Three directions | 20,134 tokens, 46 s | 17,529 tokens, 96 s |
| A change to A1, with someone on the canvas meanwhile | 24,879 tokens, 9 s | 21,013 tokens, 34 s |
| A change to D1, the branch made on the canvas | 30,510 tokens, 13 s | 24,606 tokens, 35 s |

With both agents, the canvas could be dragged while the agent worked, nothing opened by itself, and the draft stayed. The pictures show the cards of that day, with one for each direction. The change to the branch became D2, with the new column that was asked for. A1 stayed approved, and everything was the same after a restart.

One check failed in the Codex half: the canvas after the restart. Both discussions had the same name, and the script opened the first one, which was that of Claude Code. The saved pages, played back without an agent, are right in both. The script gives each discussion its own name now, and only its rehearsal ran since then.

![Pages by Claude Code](previews/v2a/live-claude.png)

More: [pages by Codex](previews/v2a/live-codex.png), [while Codex works](previews/v2a/live-while-working.png).

## Problems found on the way

The last four come from a code review and from the change to one card for each revision.

| Problem | Root cause |
| --- | --- |
| V left the preview while someone used it | Chromium can also hand a key of a focused frame to the window, with the body as its target. The focused element is checked now |
| The focus went to the button and not to the card | It was chosen before the canvas had measured its pane, when no card had a place yet |
| In a pane of 280 pixels, the preview pushed the window sideways | Its controls have a fixed width of about 330 pixels, already before the canvas. The width buttons get a line of their own now |
| "Fit all" was lost when Tab reached an outer card | Those cards are exactly on the margin, and a rounding error counted as a move |
| A held Enter branched and then opened the copy | It clicks again and again while the focus moves on. Repeats are ignored in the Studio |
| A slow branch replaced a preview that was opened meanwhile | The copy was selected without a look at what was on screen by then |
| Coming back moved the canvas a little | The focus returned to the current card, and a card with the focus is brought into view. Only Tab does that now |

## Not verified

- **A real trackpad.** The tests send what Chromium makes of a pinch, a wheel with Ctrl. The speed and feel under real fingers need a person, also over a thumbnail.
- A real input method. The test sends a key that is marked as composing.
- Touch screens. One finger should move the canvas, and there is no pinch for two.
- Windows, Linux and a mouse wheel with Ctrl.

## Limits

- With more than 24 cards on screen, those at the edge show a name instead of a picture.
- Each direction takes a row, so "Fit all" gets small with many of them. With 40 it shows 6%, and only "Current" and moving around help.
- A branch from a later revision stands above the branches from earlier ones, so those move down when it is made.
- After a restart, the canvas starts with the first look.
- Left for later: comments on elements, variations by an agent, and designs with several sources.

## For other branches

- No migration, and no change in core, contracts, preload or the main process.
- New in `studio/`: `canvas-layout.ts` (rows and camera, without a window), `canvas.tsx`, `canvas.css`, `canvas-keys.ts`, `canvas-command.ts` and `studio-parts.tsx`, which has the close button and `ScreenProps` from `studio.tsx`.
- The grid and `showDirections` are gone. `showCanvas` and `showRevision` take their place, and what the grid had at its bottom is in the + of the canvas.
- `control.branch(from, true)` stays on the canvas. It gives back the ID of the copy.
- `.studio` is a container now, so its styles can ask for the width of the pane.
- Outside of `studio/`, only the icon `canvas` in `controls.tsx`.
