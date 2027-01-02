import { expect, type Locator } from "@playwright/test";

const white = "rgb(255, 255, 255)";

/** What a button looks like: its background, and the color of every word and key in it that shows. The words can lie in elements of their own. */
export const colorsOf = (button: Locator) => button.evaluate((node: any) => {
  const { document, getComputedStyle } = node.ownerDocument.defaultView;
  const walker = document.createTreeWalker(node, 4);
  const words: Record<string, string> = {};
  while (walker.nextNode()) {
    const text = walker.currentNode.data.trim();
    const style = getComputedStyle(walker.currentNode.parentElement);
    if (text && style.visibility === "visible") words[text] = style.color;
  }
  return { background: getComputedStyle(node).backgroundColor, words };
});

/** All words of a button have one color. Waits for the transition of the background. */
async function expectColors(button: Locator, background: string, color: string, words: number) {
  await expect.poll(async () => {
    const colors = await colorsOf(button);
    return { background: colors.background, colors: Object.values(colors.words) };
  }).toEqual({ background, colors: Array<string>(words).fill(color) });
}

/** A main button with its shortcut, at rest, below the pointer and with the focus of the keyboard. `capture` gets each state. */
export async function expectPrimary(button: Locator, capture: (state: string) => Promise<unknown> = async () => {}) {
  const { mouse, keyboard } = button.page();
  await expect(button).toBeEnabled();
  await mouse.move(0, 0);
  await expectColors(button, "rgb(89, 69, 182)", white, 2);
  await expect(button).toHaveCSS("opacity", "1");
  await capture("ready");
  await button.hover();
  await expectColors(button, "rgb(70, 53, 156)", white, 2);
  await capture("hover");
  await mouse.move(0, 0);
  await button.focus();
  // Only a key shows the ring.
  await keyboard.press("Shift+Tab");
  await keyboard.press("Tab");
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS("outline-style", "solid");
  await expectColors(button, "rgb(89, 69, 182)", white, 2);
  await capture("focus");
}

/** It waits, and the word for that took the place of the others. */
export async function expectWaiting(button: Locator) {
  await expect(button).toHaveAttribute("data-lit", "true");
  await expect(button).toBeDisabled();
  await expectColors(button, "rgb(239, 237, 250)", "rgb(113, 106, 156)", 1);
}
