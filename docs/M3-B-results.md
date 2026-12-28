# M3-B results

> Changed later: replies no longer offer their HTML as designs. Agents write [Studio files](discussion-instructions.md#studio-files), which appear by themselves. The steps below that open a design from a reply describe the earlier behavior.

A discussion can have mockups beside it. They come from a reply or from the clipboard, and no repository is involved. No live agent was used. Since [V2-A](Studio-V2-A-results.md), a canvas takes the place of the grid of directions.

    ask ── draft ── you send it ── reply with ```html ── "Open in Studio" ─┐
    paste, also without an agent ─────────────────────────────────────────┤
                                                                          ▼
      direction A   A1 ── A2 ── A3          revisions never change, and stay behind the newest
                     │
      direction B    └─ Branch ── B1 ── B2
                     │
                     └─ Approve ── a line in the discussion, and a stable ID for the handoff

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario studio
    pnpm build && pnpm start --profile studio   # by hand, with the scripted agent

Pictures of each step: `OCTAVE_SCREENSHOTS=<folder> pnpm test:e2e --scenario studio`.

### Walkthrough

Use a new profile name to start again from the beginning.

1. Open "Agent diagnostics" in the project Octave. Click "Design Studio" above the message. The draft stays.
2. Click "Ask for three directions". The request joins the draft, and nothing is sent. Press ⌘Enter.
3. When the reply has ended, three designs stand below it. Nothing has opened by itself. Click "Open 3 as directions".
4. Click A1. Try "Desktop" and "Phone" at the top, and drag the edge of the pane.
5. A1 stands above the message, because it is selected in the Studio. Type `Change the mockup to warmer colors` and press ⌘Enter. Below the reply, open A2.
6. Click A1 below the preview. Click "Approve A1". A line appears at the end of the discussion.
7. Open the canvas and click "Branch A1". D1 starts as a copy of A1. Click the grid at the top left to see all four directions.
8. In the discussion, click "Show A1" beside the approval. It is the approved revision, although A2 is newer. Click "•••", then "Export", and open the file in a browser.
9. Open "Passenger types" and its Design Studio. It is empty. Click "Paste HTML", paste the lines below and click "Open preview". It says "Left out 1 script and 1 outside file."

        <title>Try me</title><script>alert(1)</script>
        <img src="https://example.com/a.png" alt="Missing"><h1>Still here</h1><a href="https://example.com">A link that goes nowhere</a>

10. Make the window as small as it gets. Chat and preview stay side by side, and the button at the top left brings the discussions back.
11. Quit, and run `pnpm start --profile studio` again. Designs, approvals and drafts are there.

![Directions side by side](previews/m3/studio-directions.png)

More: [start](previews/m3/studio-start.png), [designs in a reply](previews/m3/studio-reply.png), [revision](previews/m3/studio-revision.png), [branch](previews/m3/studio-branch.png), [approved revision](previews/m3/studio-approved.png), [what is left out](previews/m3/studio-left-out.png), [760 × 480](previews/m3/studio-small.png), [directions at 760 × 480](previews/m3/studio-small-directions.png), [beside a linked idea](previews/m3/studio-beside-linked-idea.png).

## How it behaves

| | |
| --- | --- |
| Asking | Writes a request into the draft and keeps what was there. Sending is the ordinary way |
| Which page is meant | The revision that is selected in the Studio goes along with every message, and stands above the message field. An agent gets the path of a file. A pasted page goes along once for each agent. On the canvas, a card counts once you opened it |
| Covered chat | In a narrow window the Studio lies over the chat. After closing it, the next message still gets the revision, unless you remove it |
| Opening | Only by a click, only from a finished reply, and only for a block that was closed. The same block opens once |
| Next revision | Goes to the direction on screen, also from an older revision. Its exact parent is kept |
| New direction | "Branch" on the canvas, "New direction" below a reply, "Open 3 as directions", or a choice when pasting |
| Approval | One exact revision. A newer approval takes over, and the older line stays |
| Panes | Linked ideas and Design Studio take turns. Drafts, selected text and pasted text stay |
| Small window | Below 1000 pixels, the list of discussions gives way to the Studio. The chat keeps at least 320 pixels |

## Isolation

| Layer | What it stops |
| --- | --- |
| `<iframe sandbox="">` | Scripts, forms, windows, automatic refresh and access to the page around it. The bridge does not exist there |
| Policy inside the page | Every address except `data:`, so also the network and local files |
| `will-frame-navigate` in the main process | A frame that wants to go to another page |
| Clean-up of the markup | Links that would replace the preview with an error. It also counts what is missing |

The scenario opens a page that tries all of this against a local server and a local file. The server sees no connection. The first two layers are also tried without the clean-up. The export has the same policy and no scripts or outside files. Links to web pages stay in it, and a browser follows them on a click.

## For the handoff

    window.octave.designs.get(revisionId)   // in a window
    core.designOf(revisionId)               // in the core

Both give `id`, `label`, `title`, `html`, `parentId`, `source` and `isApproved`. `html` is the markup as it was written, so never run it. `prepareDesign(html).file` in `studio/preview-document.ts` gives the page that is exported. The approved revision of a discussion is `currentApproval(workspace.designs.approvals, discussionId)`.

## Limits

- An approval cannot be taken back. Approving another revision replaces it.
- An approval is not told to the agent. It can join the Handoff since [M3-D](M3-D-results.md).
- A design with scripts shows only what its HTML and CSS do. Web fonts and pictures from the web are left out.
- A page without a `<!doctype>` gets one, so an old page can look slightly different.
- Only the first HTML block of a pasted reply is used. Separate CSS blocks are not joined.
- A direction cannot be renamed or removed.
- Which pane was open and which revision was on screen lasts until the window reloads.
- Both real agents answered the request as asked in the [live check of M3-D](M3-D-results.md#live-check), with one idea and small models. Tested on macOS only.

## For other branches

- The migration is number 10. Another branch that adds one has to put its own after it.
- The code is in `designs/` in core, `studio/` in the renderer and `designs.ts` in the contracts.
- `useIdeas` takes `panes` now, because only one pane is open at a time. Another pane needs a name in `studio/panes.ts` and a button in `ConversationTools`.
- `Conversation` has two new places, `afterReply` and `afterRun`. `useResizableWidth` takes an optional `room`.
- HTML blocks in replies scroll inside 340 pixels, and `bringIntoView` in `comments.tsx` scrolls them to a passage.
- The policy of the app allows fonts from `data:`, because a preview inherits it.
- The scripted agent draws sample pages when a message asks for HTML.
