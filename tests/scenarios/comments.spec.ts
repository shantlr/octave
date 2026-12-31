import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expectClear } from "../support/fades.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { delayNextComment } from "../support/comment-save.ts";
import { openReplay } from "../support/replay.ts";
import { expectNear } from "../support/near.ts";

type Window = { octave: OctaveBridge };

const fence = "```";
/** The same words in several places, and everything that a selection can cross. */
const reply = `## Fallback for old bookings

Treat a missing type as an **adult**. The \`fareFor()\` helper needs *one* change, and a missing type stays valid.

- Saved bookings keep their price.
- A missing type is not an error.

${fence}ts
const type = booking.type ?? "adult";
const fare = fareFor(type);
${fence}

| Passenger | Discount |
| --- | --- |
| Adult | None |
| Child | Half |

Ask before a price is shown, as in [the fare rules](https://example.com/fares).
`;

const card = (octave: Instance) => octave.page.getByRole("dialog", { name: "Passage comment" });
const field = (octave: Instance) => octave.page.getByRole("textbox", { name: "Comment", exact: true });
const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");
const thread = (octave: Instance) => octave.page.getByTestId("thread");
const send = (octave: Instance) => octave.page.getByRole("button", { name: "Send", exact: true });
const stop = (octave: Instance) => octave.page.getByRole("button", { name: "Stop", exact: true });
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const selection = (octave: Instance) => octave.page.evaluate(() => String((globalThis as unknown as { getSelection(): unknown }).getSelection()));
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);
/** Where the note comes to rest. It moves a little while it appears. */
async function boxOf(octave: Instance) {
  await card(octave).evaluate((element) => Promise.all(element.getAnimations().map(({ finished }: { finished: Promise<unknown> }) => finished)));
  return (await card(octave).boundingBox())!;
}

/** The words each kind of highlight covers. */
const marked = (octave: Instance, layer = "comment") =>
  octave.page.evaluate((name) => [...((globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights.get(name) ?? [])].map(String), layer);

/** Where words are on the screen. `nth` counts from 0 through all replies. */
function locate(octave: Instance, words: string, nth = 0) {
  return octave.page.evaluate(
    async ([text, index]) => {
      const { document, requestAnimationFrame } = globalThis as any;
      // Text that just arrived moves the end into view with the next frame.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      let left = index as number;
      for (const reply of document.querySelectorAll("[data-testid=reply-text]")) {
        const walker = document.createTreeWalker(reply, 4);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          for (let at = node.data.indexOf(text); at !== -1; at = node.data.indexOf(text, at + 1)) {
            if (left-- > 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + (text as string).length);
            const rects = [...range.getClientRects()];
            const [first, last] = [rects[0], rects.at(-1)];
            return { left: first.left, top: first.top, right: last.right, bottom: last.bottom, startY: first.top + first.height / 2, endY: last.top + last.height / 2 };
          }
        }
      }
      throw new Error(`Not on the page: ${text}`);
    },
    [words, nth] as const,
  );
}

/** Drags with the mouse, from the first letter of some words to the last letter of others. */
async function select(octave: Instance, words: string, { nth = 0, to = words, toNth = nth }: { nth?: number; to?: string; toNth?: number } = {}) {
  const { mouse } = octave.page;
  const start = await locate(octave, words, nth);
  const end = await locate(octave, to, toNth);
  await mouse.move(start.left + 0.5, start.startY);
  await mouse.down();
  await mouse.move((start.left + end.right) / 2, end.endY, { steps: 3 });
  await mouse.move(end.right, end.endY, { steps: 3 });
  await mouse.up();
}

/** Playwright types faster than any person, so it waits for the cursor. */
async function note(octave: Instance, words: string, options?: Parameters<typeof select>[2]) {
  await select(octave, words, options);
  await expect(field(octave)).toBeFocused();
}

async function comment(octave: Instance, words: string, text: string, options?: Parameters<typeof select>[2]) {
  await note(octave, words, options);
  await octave.page.keyboard.type(text);
  await octave.page.keyboard.press("ControlOrMeta+Enter");
  await expect(card(octave)).toBeHidden();
}

async function click(octave: Instance, words: string, nth = 0) {
  const { left, right, startY } = await locate(octave, words, nth);
  await octave.page.mouse.click((left + right) / 2, startY);
}

/** With the mouse itself. A click on the locator first scrolls the thread to make room at its edge, which no person does. */
async function clickMargin(octave: Instance) {
  const { x, y } = (await thread(octave).boundingBox())!;
  await octave.page.mouse.click(x + 8, y + 40);
}

async function openReply(lab: Lab, profile: string) {
  const octave = await openReplay(lab, profile, reply);
  await octave.message.fill("What about bookings without a type?");
  await expect(send(octave)).toBeEnabled();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.reply).toContainText("the fare rules", { timeout: 15_000 });
  await expect(stop(octave)).toBeHidden();
  return octave;
}

test("selected text opens a note at once, and nothing around it moves", async ({ lab }) => {
  const octave = await openReply(lab, "write");
  const { page } = octave;
  const place = await locate(octave, "Saved bookings");
  const composer = await octave.message.boundingBox();
  // The hint of the composer changes its words. Everything in the conversation has to stay.
  await thread(octave).evaluate((element) => {
    const view = globalThis as any;
    view.shifts = [];
    const inThread = ({ node }: any) => node && element.contains(node) && !(node.parentElement ?? element).closest(".note") && !node.classList?.contains("note");
    new view.PerformanceObserver((list: any) => view.shifts.push(...list.getEntries().flatMap(({ sources }: any) => sources.filter(inThread).map(({ node }: any) => node.nodeName)))).observe({ type: "layout-shift" });
  });

  await test.step("the note is focused and next to the text, without a button in between", async () => {
    await note(octave, "keep their price");
    const passage = await locate(octave, "keep their price");
    const box = await boxOf(octave);
    expect(Math.abs(box.x - passage.left)).toBeLessThanOrEqual(2);
    expect(box.y - passage.bottom).toBeGreaterThan(0);
    expect(box.y - passage.bottom).toBeLessThan(20);
    expect(await marked(octave, "comment-open")).toEqual(["keep their price"]);
    await octave.screenshot("30-note");
  });

  await test.step("the passage can still be copied, and a selection in the note goes first", async () => {
    // Made here, so the clipboard of the person who runs the tests stays as it is.
    const copy = () =>
      field(octave).evaluate((element) => {
        const view = globalThis as any;
        const event = new view.ClipboardEvent("copy", { clipboardData: new view.DataTransfer(), bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented ? (event.clipboardData.getData("text/plain") as string) : undefined;
      });
    expect(await copy()).toBe("keep their price");
    await page.keyboard.type("note");
    expect(await copy()).toBe("keep their price");
    await page.keyboard.press("ControlOrMeta+a");
    expect(await copy()).toBeUndefined();
  });

  await test.step("Escape throws the note away and gives the selection back", async () => {
    await page.keyboard.press("Escape");
    await expect(card(octave)).toBeHidden();
    await expect(thread(octave)).toBeFocused();
    expect(await selection(octave)).toBe("keep their price");
    await expect(chips(octave)).toHaveCount(0);
    // The scroll bar and buttons change no selection, so they open nothing.
    await page.getByRole("button", { name: "Discussion menu" }).click();
    await page.keyboard.press("Escape");
    await expect(card(octave)).toBeHidden();
    expect((await workspace(octave)).comments).toEqual([]);
    // Pressing on text that is selected already would drag it, as everywhere.
    await click(octave, "Fallback for old");
  });

  await test.step("Enter adds lines, and only the shortcut saves", async () => {
    await note(octave, "keep their price");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card(octave)).toBeVisible();
    await page.keyboard.type("One");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Two");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Three");
    await page.keyboard.press(process.platform === "darwin" ? "Control+Enter" : "Meta+Enter");
    await expect(card(octave)).toBeVisible();
    await field(octave).fill("One\nTwo\nThree");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card(octave)).toBeHidden();
    await expect(chips(octave)).toHaveCount(1);
    expect((await workspace(octave)).comments).toMatchObject([{ quote: "keep their price", text: "One\nTwo\nThree", place: 1, places: 1 }]);
    expect(await marked(octave)).toEqual(["keep their price"]);
    // Saving is not sending, and the key that saved does not send either.
    expect((await workspace(octave)).runs.filter(({ discussionId }) => discussionId === fixtureIds.diagnostics)).toHaveLength(1);
    await expect(octave.message).toBeFocused();
  });

  await test.step("a click on the marked text opens it again", async () => {
    await click(octave, "keep their price");
    await expect(field(octave)).toHaveValue("One\nTwo\nThree");
    await expect(field(octave)).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await octave.screenshot("31-edit");
    await page.keyboard.press("Escape");
    expect((await workspace(octave)).comments[0]!.text).toBe("One\nTwo\nThree");
    // Also where an older selection lies over it.
    await note(octave, "Saved", { to: "keep their price" });
    await page.keyboard.press("Escape");
    await click(octave, "keep their price");
    await expect(field(octave)).toHaveValue("One\nTwo\nThree");
    await page.keyboard.press("Escape");
    // The same words again are the same comment.
    await note(octave, "keep their price");
    await expect(field(octave)).toHaveValue("One\nTwo\nThree");
    await field(octave).fill("Really?");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveText(["Really?"]);
  });

  await test.step("a click elsewhere keeps the words, and an empty note just goes away", async () => {
    await note(octave, "Saved bookings", { to: "not an error" });
    await clickMargin(octave);
    await expect(card(octave)).toBeHidden();
    await expect(chips(octave)).toHaveCount(1);
    await note(octave, "one", { nth: 0 });
    await click(octave, "Fallback for old");
    await expect(card(octave)).toBeHidden();
    await expect(chips(octave)).toHaveCount(1);
    await note(octave, "Fallback for old");
    await page.keyboard.type("Which ones?");
    // Straight on to the next passage.
    await note(octave, "is shown");
    await expect(field(octave)).toHaveValue("");
    await expect(field(octave)).toBeFocused();
    await expect(chips(octave)).toHaveText(["Which ones?", "Really?"]);
    await page.keyboard.press("Escape");
  });

  await test.step("two clicks take a word, three a paragraph, and a link stays a link", async () => {
    const word = await locate(octave, "helper");
    await page.mouse.dblclick(word.left + 5, word.startY);
    await expect(card(octave)).toBeVisible();
    expect(await marked(octave, "comment-open")).toEqual(["helper"]);
    await page.keyboard.press("Escape");
    await page.mouse.click(word.left + 5, word.startY, { clickCount: 3 });
    await expect(card(octave)).toBeVisible();
    expect((await marked(octave, "comment-open"))[0]).toMatch(/^Treat a missing.*stays valid\.$/);
    await page.keyboard.press("Escape");
    // From beside the link: the browser starts no selection inside of one.
    await note(octave, "as in", { to: "the fare rules" });
    expect(await marked(octave, "comment-open")).toEqual(["as in the fare rules"]);
    await expect(field(octave)).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Link address" })).toBeHidden();
    await page.keyboard.press("Escape");
    // Also while the link is still part of the selection.
    await click(octave, "the fare rules");
    await expect(page.getByRole("dialog", { name: "Link address" })).toBeVisible();
    await expect(card(octave)).toBeHidden();
    await page.keyboard.press("Escape");
  });

  await test.step("an input method keeps its keys", async () => {
    await note(octave, "helper");
    await expect(field(octave)).toBeFocused();
    const devtools = await page.context().newCDPSession(page);
    await devtools.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
    await field(octave).evaluate((element, mac) => {
      const view = globalThis as any;
      for (const init of [{ key: "Escape" }, { key: "Enter", metaKey: mac, ctrlKey: !mac }]) element.dispatchEvent(new view.KeyboardEvent("keydown", { ...init, isComposing: true, bubbles: true, cancelable: true }));
    }, process.platform === "darwin");
    await expect(card(octave)).toBeVisible();
    await devtools.send("Input.insertText", { text: "日本" });
    await expect(field(octave)).toHaveValue("日本");
    await page.keyboard.press("Escape");
  });

  await test.step("a selection of more than one message, or outside of a reply, opens nothing", async () => {
    const bubble = (await page.locator(".bubble").first().boundingBox())!;
    const end = await locate(octave, "Fallback for old");
    await page.mouse.move(bubble.x + 20, bubble.y + 20);
    await page.mouse.down();
    await page.mouse.move(end.right, end.endY, { steps: 5 });
    await page.mouse.up();
    expect(await selection(octave)).toContain("Fallback");
    await page.mouse.dblclick(bubble.x + 30, bubble.y + 20);
    await page.waitForTimeout(400);
    await expect(card(octave)).toBeHidden();
  });

  expectNear(await locate(octave, "Saved bookings"), place);
  expectNear(await octave.message.boundingBox(), composer);
  expect(await page.evaluate(() => (globalThis as any).shifts)).toEqual([]);
  await octave.quit();
});

// Guards against a fixed bug (6aff2fe8): a dismissed note vanished at once, or stayed in the way while it faded.
test("a note fades in away from its passage, takes the first key and fades out", async ({ lab }) => {
  const octave = await openReply(lab, "entrance");
  const { page } = octave;
  /** Stops each entrance before its first frame, so the test does not depend on timing. */
  await page.evaluate(() => {
    const view = globalThis as any;
    view.entrances = [];
    view.exits = [];
    new view.MutationObserver((changes: any[]) => {
      for (const node of changes.flatMap(({ addedNodes }) => [...addedNodes])) {
        if (!node.classList?.contains("note")) continue;
        const animations = node.getAnimations();
        for (const animation of animations) animation.pause();
        const { opacity } = view.getComputedStyle(node);
        (node.inert ? view.exits : view.entrances).push({ opacity, top: node.getBoundingClientRect().top, timings: animations.map((animation: any) => [animation.effect.getTiming().delay, animation.effect.getTiming().duration]) });
      }
    }).observe(view.document.body, { subtree: true, childList: true });
  });
  const entrance = () => page.evaluate(() => (globalThis as any).entrances.at(-1) as { opacity: string; top: number; timings: number[][] });
  const picture = page.locator(".note[inert]");
  /** What fades out is stopped as well. Looks at it halfway, then lets it end. */
  const leave = async () => {
    await expect(card(octave)).toBeHidden();
    await expect(picture).toHaveCount(1);
    const exit = await page.evaluate(() => (globalThis as any).exits.at(-1) as { opacity: string; top: number; timings: number[][] });
    expect(exit.timings).toHaveLength(1);
    const halfway = await picture.evaluate((element) => {
      const [animation] = element.getAnimations();
      animation.currentTime = 50;
      const opacity = Number(element.ownerDocument.defaultView!.getComputedStyle(element).opacity);
      const { left, top, width, height } = element.getBoundingClientRect();
      const isInTheWay = element.contains(element.ownerDocument.elementFromPoint(left + width / 2, top + height / 2));
      animation.play();
      return { opacity, top: top as number, isInTheWay };
    });
    expect(halfway.opacity).toBeGreaterThan(0);
    expect(halfway.opacity).toBeLessThan(Number(exit.opacity));
    expectNear(halfway.top, exit.top);
    expect(halfway.isInTheWay).toBe(false);
    await expect(page.locator(".note")).toHaveCount(0);
    return exit;
  };
  const at = (time: number) =>
    card(octave).evaluate((element, currentTime) => {
      element.getAnimations()[0]!.currentTime = currentTime;
      return { opacity: Number(element.ownerDocument.defaultView!.getComputedStyle(element).opacity), top: element.getBoundingClientRect().top as number };
    }, time);
  const play = () => card(octave).evaluate((element) => element.getAnimations().forEach((animation: any) => animation.play()));

  await test.step("below its passage it moves down, and the first key counts", async () => {
    await note(octave, "keep their price");
    const first = await entrance();
    expect(first.opacity).toBe("0");
    await page.keyboard.type("N");
    await expect(field(octave)).toHaveValue("N");
    const halfway = await at(40);
    expect(halfway.opacity).toBeGreaterThan(0);
    expect(halfway.opacity).toBeLessThan(1);
    expect(halfway.top).toBeGreaterThan(first.top);
    await play();
    await page.keyboard.type("ow");
    const { y } = await boxOf(octave);
    expect(y).toBeGreaterThan((await locate(octave, "keep their price")).bottom);
    expect(y).toBeGreaterThan(first.top);
    await expect(card(octave)).toHaveCSS("opacity", "1");
    await expect(field(octave)).toHaveValue("Now");
    await page.keyboard.press("Escape");
    const exit = await leave();
    expect(exit.opacity).toBe("1");
    expectNear(exit.top, y);
  });

  await test.step("dismissed while it appears, nothing stays", async () => {
    // Different words: Escape gives the selection back, and pressing on selected text would drag it.
    for (const [words, dismiss] of [["Saved bookings", () => page.keyboard.press("Escape")], ["A missing", () => clickMargin(octave)]] as const) {
      await note(octave, words);
      const shown = await at(40);
      await dismiss();
      const exit = await leave();
      // From where it was, without a jump to full strength.
      expect(Number(exit.opacity)).toBeCloseTo(shown.opacity, 1);
      expectNear(exit.top, shown.top);
      expect(await marked(octave, "comment-open")).toEqual([]);
    }
  });

  await test.step("a comment chosen from several takes over without another entrance", async () => {
    for (const words of ["keep their price", "their price"]) {
      await note(octave, words);
      await play();
      // Saved before its first frame, it would leave without having been visible.
      await boxOf(octave);
      await page.keyboard.type(words);
      await page.keyboard.press("ControlOrMeta+Enter");
      await leave();
    }
    await click(octave, "their");
    const several = page.getByRole("dialog", { name: "Comments on this passage" });
    await several.evaluate((element) => element.getAnimations().forEach((animation: any) => animation.play()));
    await several.getByRole("button", { name: "their price", exact: true }).click();
    await expect(field(octave)).toHaveValue("their price");
    expect(await entrance()).toMatchObject({ opacity: "1", timings: [] });
    await expect(picture).toHaveCount(0);
    await page.keyboard.press("Escape");
    await leave();
  });

  await test.step("above its passage it moves up", async () => {
    // Close to the lower edge there is no room below.
    await resize(octave, 820, 600);
    await expect.poll(() => page.evaluate(() => (globalThis as any).innerWidth)).toBe(820);
    const { bottom } = await locate(octave, "Ask before");
    await thread(octave).evaluate((element, end) => (element.scrollTop += end - element.getBoundingClientRect().bottom + 60), bottom);
    await note(octave, "Ask before");
    const first = await entrance();
    expect(first.opacity).toBe("0");
    await play();
    const { y, height } = await boxOf(octave);
    expect(y + height).toBeLessThan((await locate(octave, "Ask before")).top);
    expect(first.top).toBeGreaterThan(y);
    await octave.screenshot("39-note-above");
    await page.keyboard.press("Escape");
    await leave();
  });

  await test.step("with reduced motion it comes and goes at once", async () => {
    const before = await page.evaluate(() => (globalThis as any).exits.length);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await note(octave, "is shown");
    expect(await entrance()).toMatchObject({ opacity: "1", timings: [] });
    await page.keyboard.press("Escape");
    await expect(page.locator(".note")).toHaveCount(0);
    expect(await page.evaluate(() => (globalThis as any).exits.length)).toBe(before);
  });
  await octave.quit();
});

test("passages cross formatting, code and tables, repeat, overlap, and go out in one message", async ({ lab }) => {
  const octave = await openReply(lab, "passages");
  const { page } = octave;
  await comment(octave, "missing type as an", "Also for groups?", { to: "helper" });
  await comment(octave, "booking.type", "Name it passengerType", { to: "fare = fareFor" });
  await comment(octave, "Adult", "Seniors?", { to: "Child" });
  await comment(octave, "issing type", "Third place", { nth: 2 });
  // Inside the first passage.
  await comment(octave, "adult", "Or a senior?");

  const saved = (await workspace(octave)).comments;
  expect(saved.map(({ quote, place, places }) => ({ quote, place, places }))).toEqual([
    { quote: "missing type as an adult. The fareFor() helper", place: 1, places: 1 },
    { quote: 'booking.type ?? "adult";\nconst fare = fareFor', place: 1, places: 1 },
    { quote: "Adult\tNone\nChild", place: 1, places: 1 },
    { quote: "issing type", place: 3, places: 3 },
    { quote: "adult", place: 1, places: 2 },
  ]);
  expect((await marked(octave)).sort()).toEqual(["missing type as an adult. The fareFor() helper", 'booking.type ?? "adult";\nconst fare = fareFor', "AdultNoneChild", "issing type", "adult"].sort());
  expect(await marked(octave, "comment-overlap")).toEqual(["adult"]);
  // In the order of the text, not of the writing.
  const inOrder = ["Also for groups?", "Or a senior?", "Third place", "Name it passengerType", "Seniors?"];
  await expect(chips(octave)).toHaveText(inOrder);
  await octave.screenshot("32-highlights");

  await test.step("where two passages overlap, both comments are offered", async () => {
    await click(octave, "adult");
    const list = page.getByRole("dialog", { name: "Comments on this passage" });
    await expect(list.getByRole("button")).toHaveText(["Also for groups?", "Or a senior?"]);
    await octave.screenshot("33-overlap");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await click(octave, "adult");
    await list.getByRole("button", { name: "Or a senior?" }).click();
    await expect(field(octave)).toHaveValue("Or a senior?");
    await page.keyboard.press("Escape");
    // Next to it there is only one.
    await click(octave, "missing type as an");
    await expect(field(octave)).toHaveValue("Also for groups?");
    await page.keyboard.press("Escape");
  });

  await test.step("a chip can be removed", async () => {
    await page.getByRole("button", { name: "Remove comment: Seniors?" }).click();
    await expect(chips(octave)).toHaveCount(4);
    expect(await marked(octave)).toHaveLength(4);
    await expect(octave.message).toBeFocused();
  });

  await test.step("comments and a general message are sent together", async () => {
    await octave.message.fill("Otherwise fine.");
    await expect(page.getByRole("status").filter({ hasText: "Sends with 4 comments" })).toBeVisible();
    await octave.message.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("");
    const sent = page.locator(".bubble").nth(1);
    await expect(sent).toHaveText(
      [
        "> missing type as an adult. The fareFor() helper\n\nAlso for groups?",
        "> adult\n\n(Place 1 of 2 with these words in the reply)\n\nOr a senior?",
        "> issing type\n\n(Place 3 of 3 with these words in the reply)\n\nThird place",
        '> booking.type ?? "adult";\n> const fare = fareFor\n\nName it passengerType',
        "---\n\nOtherwise fine.",
      ].join("\n\n"),
      { useInnerText: true },
    );
    expect(await marked(octave)).toEqual([]);
    await expect(octave.reply).toHaveCount(2);
    await expect(stop(octave)).toBeHidden({ timeout: 15_000 });
    await sent.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await octave.screenshot("34-sent");
  });

  await test.step("a comment alone is enough, and the sent message before it stays the same", async () => {
    const before = await page.locator(".bubble").allInnerTexts();
    await expect(send(octave)).toBeDisabled();
    await thread(octave).evaluate((element) => (element.scrollTop = element.scrollHeight));
    // The same reply came twice. This is on the second one.
    await comment(octave, "Half", "Free below two?", { nth: 1 });
    await expect(send(octave)).toBeEnabled();
    await send(octave).click();
    await expect(chips(octave)).toHaveCount(0);
    await expect(page.locator(".bubble")).toHaveCount(3);
    expect(await page.locator(".bubble").allInnerTexts()).toEqual([...before, "> Half\n\nFree below two?"]);
    const { entries, runs } = await workspace(octave);
    expect(runs.filter(({ discussionId }) => discussionId === fixtureIds.diagnostics)).toHaveLength(3);
    expect(entries.findLast(({ role }) => role === "user")?.text).toBe("> Half\n\nFree below two?");
    await expect(stop(octave)).toBeHidden({ timeout: 15_000 });
  });
  await octave.quit();
});

test("a comment and an image go out together without any words", async ({ lab }) => {
  const octave = await openReply(lab, "comment-image");
  const { page } = octave;
  await comment(octave, "helper", "Like in this picture");
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await page.locator('.composer input[type="file"]').setInputFiles({ name: "layout.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") });
  await expect(page.locator(".composer .attachment-image img")).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const request = page.locator(".request").last();
  await expect(request).toContainText("Like in this picture");
  await expect(request.getByRole("button", { name: "Preview layout.png" })).toBeVisible();
  await expect(request).not.toContainText("---");
  await expect(request).not.toContainText(".octave");
});

test("Send waits for a failed comment edit and includes the retried words once", async ({ lab }) => {
  const octave = await openReply(lab, "send-edited-comment");
  await comment(octave, "helper", "Original");
  const failSave = await delayNextComment(octave);
  await click(octave, "helper");
  await field(octave).fill("Changed");
  await field(octave).press("ControlOrMeta+Enter");
  await expect(field(octave)).not.toBeEditable();
  await expect(send(octave)).toBeDisabled();
  await expect(octave.page.getByRole("button", { name: "Remove comment: Original" })).toBeDisabled();
  await failSave();
  await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
  await expect(send(octave)).toBeDisabled();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveText(["Original"]);
  await expect(field(octave)).toHaveValue("Changed");
  await field(octave).press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveText(["Changed"]);
  await send(octave).click();
  await expect(octave.page.locator(".bubble").nth(1)).toHaveText("> helper\n\nChanged", { useInnerText: true });
  await expect(chips(octave)).toHaveCount(0);
  await octave.quit();
});

test("returning before a comment save fails keeps the edit until cancelled", async ({ lab }) => {
  const octave = await openReply(lab, "pending-edit");
  await comment(octave, "helper", "Original");
  const failSave = await delayNextComment(octave);
  await click(octave, "helper");
  await field(octave).fill("Changed");
  await octave.row("OES", "Passenger types").click();
  await expect(card(octave)).toBeHidden();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(field(octave)).toHaveValue("Changed");
  await expect(field(octave)).not.toBeEditable();
  await failSave();
  await expect(field(octave)).toBeEditable();
  await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
  await octave.row("OES", "Passenger types").click();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(field(octave)).toHaveValue("Changed");
  await field(octave).press("Escape");
  await expect(card(octave)).toBeHidden();
  await expect(chips(octave)).toHaveText(["Original"]);
  await octave.quit();
});

test("a comment save that fails after switching discussions returns to its passage for retry", async ({ lab }) => {
  const octave = await openReply(lab, "delayed-comment");
  const failSave = await delayNextComment(octave);
  await note(octave, "helper");
  await field(octave).fill("Keep these words");
  await octave.row("OES", "Passenger types").click();
  await expect(card(octave)).toBeHidden();
  await failSave();
  await expect(chips(octave)).toHaveCount(0);
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(field(octave)).toHaveValue("Keep these words");
  await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
  expect(await marked(octave, "comment-open")).toEqual(["helper"]);
  await field(octave).press("ControlOrMeta+Enter");
  await expect(chips(octave)).toHaveText(["Keep these words"]);
  await octave.row("OES", "Passenger types").click();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(card(octave)).toBeHidden();
  await expect(chips(octave)).toHaveCount(1);
  await octave.quit();
});

test("comments stay with their discussion through switches, reloads and restarts", async ({ lab }) => {
  const octave = await openReply(lab, "kept");
  const { page } = octave;
  await comment(octave, "helper", "Rename it");
  await octave.message.fill("Half a thought");

  await test.step("another project shows none of it, and words that were not saved yet are kept", async () => {
    await note(octave, "Saved bookings");
    await page.keyboard.type("Not finished");
    await octave.row("OES", "Passenger types").click();
    await expect(chips(octave)).toHaveCount(0);
    await expect(card(octave)).toBeHidden();
    expect(await marked(octave)).toEqual([]);
    expect(await marked(octave, "comment-open")).toEqual([]);
    await octave.row("Octave", "Agent diagnostics").click();
    await expect(chips(octave)).toHaveText(["Rename it", "Not finished"]);
    expect((await marked(octave)).sort()).toEqual(["Saved bookings", "helper"]);
    await expect(octave.message).toHaveValue("Half a thought");
  });

  await test.step("a reload", async () => {
    await click(octave, "Saved bookings");
    await page.keyboard.type(" yet");
    await page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await expect(chips(octave)).toHaveText(["Rename it", "Not finished yet"]);
    expect(await marked(octave)).toHaveLength(2);
  });
  await octave.quit();

  await test.step("a restart, and another profile knows nothing", async () => {
    const [again, other] = await Promise.all([lab.open("kept"), lab.open("stranger")]);
    for (const instance of [again, other]) await instance.row("Octave", "Agent diagnostics").click();
    await expect(chips(again)).toHaveText(["Rename it", "Not finished yet"]);
    await expect(chips(other)).toHaveCount(0);
    await chips(again).getByRole("button", { name: "Edit comment: Rename it" }).click();
    await expect(field(again)).toHaveValue("Rename it");
    expect(await marked(again, "comment-open")).toEqual(["helper"]);
    await Promise.all([again.quit(), other.quit()]);
  });

  await test.step("a passage that is not where it was is never marked elsewhere", async () => {
    const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
    // As if a later version of Octave showed the same reply with other words before the passage.
    database.exec("UPDATE entries SET text = 'Intro, helper.' || char(10, 10) || text WHERE role = 'agent' AND text LIKE '%Fallback%'");
    database.close();
    const changed = await lab.open("kept");
    await changed.row("Octave", "Agent diagnostics").click();
    await expect(chips(changed)).toHaveCount(2);
    expect(await marked(changed)).toEqual([]);
    await chips(changed).getByRole("button", { name: "Edit comment: Rename it" }).click();
    await expect(card(changed)).toContainText("not in its place any more");
    await expect(card(changed).locator("blockquote")).toHaveText("helper");
    expect(await marked(changed, "comment-open")).toEqual([]);
    await changed.screenshot("35-lost");
    await changed.quit();
  });
});

test("a note survives older pages, a growing reply and a new size", async ({ lab }) => {
  let octave = await lab.open("long", { scenario: "long-history" });
  const articles = () => octave.page.locator("article");
  const inView = async () => {
    const pane = (await thread(octave).boundingBox())!;
    const box = await boxOf(octave);
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
    expect(box.y).toBeGreaterThanOrEqual(pane.y);
    expect(box.y + box.height).toBeLessThanOrEqual(pane.y + pane.height);
  };

  await test.step("a passage in the growing reply stays selected while typing", async () => {
    await octave.deliver(1);
    await expect(octave.reply.last()).toContainText("passenger type");
    const { left, right, startY } = await locate(octave, "passenger type");
    const { mouse } = octave.page;
    await mouse.move(left + 0.5, startY);
    await mouse.down();
    await mouse.move(right, startY, { steps: 4 });
    await octave.deliver(1);
    await mouse.up();
    await expect(octave.reply.last()).toContainText("no type");
    await expect(field(octave)).toBeFocused();
    await octave.page.keyboard.type("Which types?");
    await octave.deliver(1);
    await expect(octave.reply.last()).toContainText("as an adult");
    await expect(field(octave)).toBeFocused();
    expect(await marked(octave, "comment-open")).toEqual(["passenger type"]);
    await octave.screenshot("brainstorm-streaming");
    await octave.page.keyboard.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveText(["Which types?"]);
    await octave.page.getByRole("button", { name: "Remove comment: Which types?" }).click();
    await expect(chips(octave)).toHaveCount(0);
  });

  await test.step("text that arrives below does not move the passage or take the focus", async () => {
    await expect(octave.page.getByText("Sample answer 125.")).toBeInViewport();
    await note(octave, "answer 125");
    await octave.page.keyboard.type("While ");
    const passage = await locate(octave, "answer 125");
    const box = await boxOf(octave);
    await octave.deliver(3);
    await expect(octave.permission).toBeAttached();
    await octave.page.keyboard.type("it works");
    await expect(field(octave)).toHaveValue("While it works");
    expect(await locate(octave, "answer 125")).toEqual(passage);
    expect(await boxOf(octave)).toEqual(box);
    await octave.page.keyboard.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveCount(1);
    expect(await locate(octave, "answer 125")).toEqual(passage);
    // A comment can go to the agent while it works.
    await expect(send(octave)).toBeEnabled();
  });

  await test.step("older messages arrive above an open note", async () => {
    await octave.page.getByText("Sample answer 97.").scrollIntoViewIfNeeded();
    await expect(articles()).toHaveCount(60);
    await octave.page.getByText("Sample answer 97.").scrollIntoViewIfNeeded();
    await note(octave, "answer 97");
    await octave.page.keyboard.type("Old");
    const answer = octave.page.getByText("Sample answer 97.");
    await thread(octave).evaluate((element) => (element.scrollTop = 500));
    await expect(articles()).toHaveCount(90);
    await expect(field(octave)).toBeFocused();
    await octave.page.keyboard.type("er");
    await answer.scrollIntoViewIfNeeded();
    const passage = await locate(octave, "answer 97");
    const box = await boxOf(octave);
    expect(Math.min(Math.abs(box.y - passage.bottom), Math.abs(passage.top - box.y - box.height))).toBeLessThan(20);
    await octave.page.keyboard.press("ControlOrMeta+Enter");
    await expect(chips(octave)).toHaveText(["Older", "While it works"]);
  });
  await octave.quit();

  octave = await lab.open("long", { scenario: "long-history" });
  await test.step("a chip finds a passage that is not loaded yet", async () => {
    await expect(articles()).toHaveCount(30);
    await expect(chips(octave)).toHaveText(["Older", "While it works"]);
    await chips(octave).getByRole("button", { name: "Edit comment: Older" }).click();
    await expect(field(octave)).toHaveValue("Older");
    await expect(octave.page.getByText("Sample answer 97.")).toBeInViewport();
    expect(await marked(octave, "comment-open")).toEqual(["answer 97"]);
    await inView();
    await expectClear(thread(octave), octave.page.getByText("Sample answer 97."));
    await expectClear(thread(octave), card(octave));
    await octave.screenshot("36-older");
  });

  await test.step("the note stays with its passage in any size", async () => {
    for (const [width, height] of [[820, 600], [1340, 840], [760, 480]] as const) {
      await resize(octave, width, height);
      await expect.poll(() => octave.page.evaluate(() => (globalThis as any).innerWidth)).toBe(width);
      await expect
        .poll(async () => {
          const passage = await locate(octave, "answer 97");
          const box = await boxOf(octave);
          return Math.min(Math.abs(box.y - passage.bottom), Math.abs(passage.top - box.y - box.height));
        })
        .toBeLessThan(20);
      await inView();
    }
    await expect(field(octave)).toBeFocused();
    await octave.screenshot("37-small");
  });
  await octave.quit();
});

test("many comments stay in one line, and a crashed core loses no words silently", async ({ lab }) => {
  const octave = await openReply(lab, "many");
  const { page } = octave;
  const words = ["Fallback", "helper", "Saved", "price", "error", "Passenger", "Discount", "Half"];
  for (const word of words) await comment(octave, word, `A longer comment about ${word}, with ${"unbreakable".repeat(6)}`);
  await expect(chips(octave)).toHaveCount(words.length);
  const row = (await page.getByRole("list", { name: "Comments in this draft" }).boundingBox())!;
  const composer = (await page.locator(".composer").boundingBox())!;
  // One line, as high as one comment.
  expect(row.height).toBeLessThan((await chips(octave).first().boundingBox())!.height * 2);
  expect(row.x + row.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
  await expect(chips(octave).last()).toBeInViewport();
  await octave.screenshot("38-many");

  await note(octave, "Child");
  await page.keyboard.type("Lost?");
  await octave.app.evaluate(({ app }) => void process.kill(app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid, "SIGKILL"));
  await expect(octave.message).not.toBeEditable();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
  await expect(field(octave)).toHaveValue("Lost?");
  await octave.quit();
});
