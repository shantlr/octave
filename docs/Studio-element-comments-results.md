# Comments on parts of a mockup

In the Design Studio, press C or "Comment", point at anything in the mockup and click. The comment gets a numbered pin and waits beside the message, together with comments on replies and code. Everything goes out in one message.

![Four comments on one page](previews/element-comments/pins.png)

More: [selecting a part](previews/element-comments/part.png), [writing](previews/element-comments/editor.png), [sent](previews/element-comments/sent.png).

## Check it

    pnpm check design-comments --scenario element-comments
    pnpm live:canvas --comments --rehearse
    pnpm live:canvas --comments                 # real agents

1. Open a discussion with a mockup, and press C. Move over a card: the frame and the names above it show what a click would take.
2. Point at a number in the card, then at its padding. The first takes the number, the second the card. ↑ goes to what is around it, ↓ back inside, ← and → to its neighbors.
3. Click, write, and press ⌘Enter. Do the same on another part.
4. Click a pin to change or delete its comment. Click a comment beside the message: the Studio goes to its element.
5. Type something in the message, or not, and press ⌘Enter. Escape ends commenting.

## How it behaves

| | |
| --- | --- |
| Detection | Every visible element, without markup for it. Pages from before and elements made by scripts work too |
| Parts | An icon, the words of a button, the button, a line of a chart, a card, and the space between cards are all different targets |
| Left out | What is invisible, empty layers over the page, and boxes around exactly the same place as what is in them |
| Names | `data-label` if the page has one, then other labels, words, headings and class names. The Studio skill asks agents for `data-label`, but nothing depends on it |
| Canvas and images | The comment keeps the point that was clicked, in percent |
| Threads | A comment goes to the thread that was open when it was started. With side threads, "Send to" picks another one for that comment, and the conversation on screen stays. If the thread finishes first, the comment waits in Main |
| The agent gets | Revision, file, names, selector, the start of the HTML, and the comment |
| Changed pages | If the page changed and the element looks different, the comment has no pin and says so. It never moves to something similar. It is still sent |
| Pasted pages | The agent may not have the page. It goes along by itself while its revision is selected in the Studio |
| Unsaved words | A click elsewhere saves them. After a failed save, they wait in the note, and the message is not sent without them |

## How a page is read

A page with scripts has an origin of its own, so the app cannot look inside. The main process adds a [small script](../apps/desktop/src/renderer/studio/inspector-frame.ts) to the end of it that answers questions about elements. The page has the same rights as this script and can imitate it. Its answers are [checked for shape and size](../apps/desktop/src/renderer/studio/inspector-reply.ts), count only after a click of the person, and can never send a message.

A page without scripts is read directly. While someone comments, its frame has `allow-same-origin` but still no `allow-scripts`, so nothing in it runs. The frame is loaded again for that, and starts at its top.

## Limits

- In a page without scripts that has the focus, C does nothing, because no script can pass it on. The button works.
- Elements inside a shadow root are commented on as their host.
- A line in a drawing has to be hit exactly.
