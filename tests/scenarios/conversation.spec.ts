import { chmodSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createApp, picture } from "../support/review-demo.ts";
import { join } from "node:path";
import { maxImageBytes, maxOpenedImageBytes, type AgentSelection, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expectClear, fadesOf } from "../support/fades.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { addBackgroundCheck, longReplySections } from "../support/markdown.ts";
import { openReplay } from "../support/replay.ts";
import { checkCopy, copyReply } from "../support/copy-block.ts";

test("copy quote and individual commands in Discussion", async ({ lab }) => {
  const octave = await openReplay(lab, "copy", copyReply);
  await ask(octave, "What should I run?");
  await checkCopy(octave, "discussion");
});

const claude: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
type Window = { octave: OctaveBridge };

const ask = async (octave: Instance, text: string) => {
  await octave.message.fill(text);
  await expect(send(octave)).toBeEnabled();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.message).toHaveValue("");
};
const opened = (octave: Instance) => octave.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const thread = (octave: Instance) => octave.page.getByTestId("thread");
const send = (octave: Instance) => octave.page.getByRole("button", { name: "Send", exact: true });
const stop = (octave: Instance) => octave.page.getByRole("button", { name: "Stop", exact: true });
const fromEnd = (octave: Instance) => thread(octave).evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
const section = (octave: Instance, number: number) => octave.page.getByRole("heading", { name: `Section ${number}`, exact: true });
const top = async (octave: Instance, number: number) => (await section(octave, number).boundingBox())!.y;
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);

test("a reply is readable Markdown, and nothing in it runs or loads", async ({ lab }) => {
  const octave = await openReplay(lab, "markdown");
  const { page, reply } = octave;
  // Remembers every address the page asks for, before the content policy could hide the attempt.
  await octave.app.evaluate(({ BrowserWindow, shell }) => {
    const state = Object.assign(globalThis, { requests: [] as string[], opened: [] as string[] });
    BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.session.webRequest.onBeforeRequest(({ url }, answer) => {
      state.requests.push(url);
      answer({});
    });
    shell.openExternal = (url) => Promise.resolve(void state.opened.push(url));
  });
  await page.evaluate(() => {
    const state = Object.assign(globalThis, { violations: [] as string[] });
    (globalThis as unknown as EventTarget).addEventListener("securitypolicyviolation", (event) => state.violations.push((event as unknown as { blockedURI: string }).blockedURI));
  });
  const address = page.url();
  const title = await page.title();

  await ask(octave, "What should checkout do **without** a type?");
  await expect(reply).toContainText("averylongaddress", { timeout: 15_000 });
  await expect(stop(octave)).toBeHidden();
  await octave.message.fill("Next question");

  await test.step("structure", async () => {
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(reply.getByRole("heading", { level: 2 })).toHaveText("Passenger types in checkout");
    await expect(reply.getByRole("heading", { level: 3 })).toHaveText("What changes");
    await expect(reply.locator("ol > li")).toHaveCount(2);
    await expect(reply.getByRole("checkbox")).toHaveCount(2);
    await expect(reply.getByRole("table")).toContainText("Child under twelve");
    await expect(reply.locator("pre")).toContainText('booking.passengerType ?? "adult"');
    await expect(reply.locator("strong").first()).toHaveText("adults");
    // What the user wrote stays as it was typed.
    await expect(page.locator(".bubble")).toHaveText("What should checkout do **without** a type?");
    await thread(octave).evaluate((element) => (element.scrollTop = 0));
    await octave.screenshot("20-reply");
    await thread(octave).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await octave.screenshot("21-reply-end");
  });

  await test.step("tags are text, and images are links", async () => {
    await expect(reply).toContainText('<script>document.title = "owned"</script>');
    await expect(reply.locator("script, img, iframe, object, embed, style, form")).toHaveCount(0);
    await expect(reply.getByRole("link", { name: "Image: Fare diagram" })).toHaveAttribute("href", "https://tracker.example/pixel.png");
    await expect(reply.getByRole("link", { name: "Image: Build status" })).toHaveAttribute("href", "https://example.com/build");
  });

  await test.step("only web addresses are links, and a click shows the address", async () => {
    await expect(reply.getByText("this trap")).toBeVisible();
    await expect(reply.getByRole("link", { name: "this trap" })).toHaveCount(0);
    await expect(reply.getByRole("link", { name: "the source" })).toHaveCount(0);
    await octave.app.evaluate(({ clipboard }) => {
      clipboard.writeText = ((text: string) => Object.assign(globalThis, { copied: text })) as unknown as typeof clipboard.writeText;
    });
    const link = reply.getByRole("link", { name: "the fare rules" });
    const card = page.getByRole("dialog", { name: "Link address" });
    await link.click();
    await expect(card).toContainText("https://example.com/fares?type=adult");
    await octave.screenshot("22-link");
    await card.getByRole("button", { name: "Copy address" }).click();
    await expect(card).toContainText("Copied");
    expect(await octave.app.evaluate(() => (globalThis as unknown as { copied: string }).copied)).toBe("https://example.com/fares?type=adult");
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(link).toBeFocused();
    // Showing the address opens nothing. Only the button does.
    expect(await opened(octave)).toEqual([]);
    await link.click();
    await card.getByRole("button", { name: "Open in browser" }).click();
    await expect(card).toBeHidden();
    await expect(link).toBeFocused();
    expect(await opened(octave)).toEqual(["https://example.com/fares?type=adult"]);
    await octave.app.evaluate(({ shell }) => void (shell.openExternal = () => Promise.reject(new Error("No browser"))));
    await link.click();
    await card.getByRole("button", { name: "Open in browser" }).click();
    await expect(card).toContainText("Could not open it.");
    await page.keyboard.press("Escape");
    // The main process checks again, whatever the page sends.
    for (const address of ["file:///etc/hosts", "javascript:1"]) expect(await page.evaluate((value) => (globalThis as unknown as Window).octave.openLink(value).then(() => "allowed", () => "refused"), address)).toBe("refused");
    // The other ways to follow a link.
    await page.keyboard.press("Enter");
    await expect(card).toBeVisible();
    await page.keyboard.press("Escape");
    await link.click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("Escape");
    await link.click({ button: "middle" });
    await link.click({ modifiers: ["Shift"] });
    await page.keyboard.press("Escape");
  });

  await test.step("text can be selected across blocks", async () => {
    await reply.getByRole("heading", { name: "What changes" }).scrollIntoViewIfNeeded();
    const start = (await reply.getByRole("heading", { name: "What changes" }).boundingBox())!;
    const end = (await reply.locator("ol > li").nth(1).boundingBox())!;
    await page.mouse.move(start.x + 1, start.y + 5);
    await page.mouse.down();
    // To the right of the line, where people usually stop.
    await page.mouse.move(end.x + 160, end.y + 12, { steps: 5 });
    // Mouseup can focus the passage comment editor and replace the browser selection.
    const selected = await page.evaluate(() => String((globalThis as unknown as { getSelection(): unknown }).getSelection()));
    await page.mouse.up();
    expect(selected).toContain("What changes");
    expect(selected).toContain("Read the type from the booking.");
    expect(selected).toContain("Fall back to an adult.");
  });

  await expect(octave.message).toHaveValue("Next question");
  expect(page.url()).toBe(address);
  expect(await page.title()).toBe(title);
  expect(octave.app.windows()).toHaveLength(1);
  expect(await page.evaluate(() => (globalThis as unknown as { violations: string[] }).violations)).toEqual([]);
  expect(await octave.app.evaluate(() => (globalThis as unknown as { requests: string[]; opened: string[] }).requests.filter((url) => !url.startsWith("file:") && !url.startsWith("devtools:")))).toEqual([]);
  expect(await opened(octave)).toHaveLength(1);
  await octave.quit();
});

test("a long reply follows the end, and leaves a reader, a selection and a draft alone", async ({ lab }) => {
  const octave = await openReplay(lab, "reading");
  const { page } = octave;
  await ask(octave, "Write something long");
  await expect(section(octave, 8)).toBeAttached({ timeout: 15_000 });
  // Text still arrives, and the thread follows it right before the next frame.
  await expect.poll(() => fromEnd(octave)).toBeLessThan(2);

  await octave.message.focus();
  await page.keyboard.type("A draft");
  await thread(octave).evaluate((element) => (element.scrollTop = 500));
  await section(octave, 3).click({ clickCount: 3 });
  const place = await top(octave, 3);
  await expect(section(octave, 14)).toBeAttached();
  expect(await top(octave, 3)).toBe(place);
  // By now the reply repeats these words, as in "Section 30". The note would quote them if it had lost its passage.
  await expect(section(octave, 30)).toBeAttached({ timeout: 15_000 });
  await expect(page.locator(".note")).toBeVisible();
  await expect(page.locator(".note")).not.toContainText("Section 3");
  // The selection opened the note, and comes back when it closes.
  await page.keyboard.press("Escape");
  await expect(page.locator(".note")).toHaveCount(0);
  expect(await page.evaluate(() => String((globalThis as unknown as { getSelection(): unknown }).getSelection()).trim())).toBe("Section 3");
  await octave.message.click();
  await page.keyboard.type(" that grows");
  await expect(octave.message).toHaveValue("A draft that grows");

  await test.step("the way back from another project leads to the same line", async () => {
    await octave.row("OES", "Passenger types").click();
    await octave.deliver(2);
    await octave.message.fill("Kept in OES");
    const before = await page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ entries }) => entries.findLast((entry) => entry.discussionId === id)!.text.length), fixtureIds.diagnostics);
    await expect.poll(() => page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ entries }) => entries.findLast((entry) => entry.discussionId === id)!.text.length), fixtureIds.diagnostics)).toBeGreaterThan(before + 300);
    await expect(octave.message).toBeFocused();
    await expect(octave.message).toHaveValue("Kept in OES");
    await octave.row("Octave", "Agent diagnostics").click();
    expect(await top(octave, 3)).toBe(place);
    await expect(octave.message).toHaveValue("A draft that grows");
  });

  await test.step("the line also stays when the pane changes its width, here or meanwhile", async () => {
    await resize(octave, 820, 840);
    await expect.poll(async () => Math.abs((await top(octave, 3)) - place)).toBeLessThanOrEqual(1);
    await octave.row("OES", "Passenger types").click();
    await resize(octave, 1340, 840);
    await expect.poll(async () => (await page.getByRole("main").boundingBox())!.width).toBeGreaterThan(900);
    await octave.row("Octave", "Agent diagnostics").click();
    expect(Math.abs((await top(octave, 3)) - place)).toBeLessThanOrEqual(1);
  });

  await test.step("back at the end, the text is followed again", async () => {
    await thread(octave).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(section(octave, longReplySections)).toBeAttached({ timeout: 30_000 });
    await expect(stop(octave)).toBeHidden();
    expect(await fromEnd(octave)).toBeLessThan(2);
    await octave.row("OES", "Passenger types").click();
    await octave.row("Octave", "Agent diagnostics").click();
    expect(await fromEnd(octave)).toBeLessThan(2);
  });

  await test.step("text that arrives while the reader reaches the end does not hold them back", async () => {
    await thread(octave).evaluate((element) => (element.scrollTop = 500));
    await expect(section(octave, 3)).toBeInViewport();
    await thread(octave).evaluate((element) => new Promise((resolve) => element.ownerDocument.defaultView!.requestAnimationFrame(() => setTimeout(resolve))));
    // Both happen before the scroll event.
    await thread(octave).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      const text = element.ownerDocument.createElement("div");
      text.style.height = "300px";
      element.firstElementChild!.append(text);
    });
    await expect.poll(() => fromEnd(octave)).toBeLessThan(2);
  });
  await octave.quit();
});

test("messages fade at both edges, and what matters stays outside the fades", async ({ lab }) => {
  const octave = await openReplay(lab, "fades");
  const { page } = octave;
  const picture = (name: string) => page.screenshot({ path: `test-reports/screenshots/${name}.png` });
  const scrollTo = (place: number) => thread(octave).evaluate((element, to) => void (element.scrollTop = to < 0 ? element.scrollHeight - element.clientHeight + to + 1 : to), place);
  const prompt = page.getByRole("button", { name: "System prompt" });
  /** In the middle of the fade. */
  const promptAtTop = () => thread(octave).evaluate((element) => {
    const [pane, button] = [element, element.querySelector(".system-prompt button")!].map((part) => (part as any).getBoundingClientRect());
    element.scrollTop += button.top - pane.top - 4;
  });

  await test.step("a conversation that fits has none", async () => {
    expect(await thread(octave).evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
    expect(await fadesOf(thread(octave))).toEqual({ top: 0, bottom: 0 });
    await picture("fade-fits");
  });

  await test.step("the end stays clear while text arrives", async () => {
    const height = () => thread(octave).evaluate((element) => element.scrollHeight);
    const start = await height();
    await ask(octave, "Write something long");
    await expect(section(octave, 8)).toBeAttached({ timeout: 15_000 });
    expect(await height()).toBeGreaterThan(start);
    await expect.poll(async () => (await fadesOf(thread(octave))).bottom).toBeLessThan(2);
    await stop(octave).click();
    await expect(stop(octave)).toBeHidden();
  });

  await test.step("they show on which side more text is", async () => {
    // -1 is the end itself.
    for (const [place, above, below, name] of [[0, false, true, "fade-start"], [415, true, true, "fade-middle"], [-1, true, false, "fade-end"]] as const) {
      await scrollTo(place);
      const { top, bottom } = await fadesOf(thread(octave));
      expect([top! > 2, bottom! > 2], `at ${place}`).toEqual([above, below]);
      await picture(name);
    }
  });

  await test.step("a button that gets the focus stops outside", async () => {
    await promptAtTop();
    expect((await fadesOf(thread(octave))).top).toBeGreaterThan(2);
    await thread(octave).focus();
    await page.keyboard.press("Tab");
    await expect(prompt).toBeFocused();
    await expectClear(thread(octave), prompt);
  });

  await test.step("so does the control of a part that was just folded", async () => {
    await prompt.click();
    await expect(prompt).toHaveAttribute("aria-expanded", "true");
    await prompt.evaluate((button: any) => Promise.all(button.nextElementSibling.getAnimations().map(({ finished }: any) => finished)));
    await promptAtTop();
    expect((await fadesOf(thread(octave))).top).toBeGreaterThan(2);
    await prompt.evaluate((button: any) => button.click());
    await expect(prompt).toHaveAttribute("aria-expanded", "false");
    await expectClear(thread(octave), prompt);
  });

  await test.step("the fades take no clicks from what is around them", async () => {
    await scrollTo(400);
    await page.getByRole("button", { name: "Save idea" }).click({ trial: true });
    await octave.message.click({ trial: true });
    await page.getByRole("button", { name: "Discussion menu" }).click({ trial: true });
  });
  await octave.quit();
});

test("lines stay apart, and a reply that cannot be drawn is shown as plain text", async ({ lab }) => {
  const reply = `Name: a\nAge: b\n\n${">".repeat(5000)} too deep\n\nStill **here**`;
  const octave = await openReplay(lab, "deep", reply);
  await ask(octave, "Go");
  await expect(octave.reply).toContainText("Still here", { timeout: 15_000 });
  await expect(octave.reply).toContainText("too deep");
  expect((await octave.reply.innerText()).startsWith("Name: a\nAge: b\n")).toBe(true);
  await expect(octave.message).toBeVisible();

  // Without a link inside, the conversation itself is what the keyboard reaches and scrolls.
  await octave.page.getByRole("button", { name: "Brief", exact: true }).focus();
  await octave.page.keyboard.press("Tab");
  await expect(thread(octave)).toBeFocused();
  await octave.quit();
});

test("older pages keep the line, the draft and the focus while a reply grows", async ({ lab }) => {
  const octave = await lab.open("paging", { scenario: "long-history" });
  const { page } = octave;
  const articles = page.locator("article");
  await expect(articles).toHaveCount(30);
  await octave.screenshot("13-long-history");
  await octave.message.fill("Still writing");
  for (const expected of [60, 90, 120]) {
    await thread(octave).evaluate((element) => (element.scrollTop = 300));
    const article = articles.nth(2);
    const handle = (await article.elementHandle())!;
    const place = (await handle.boundingBox())!.y;
    await octave.deliver();
    await expect(articles).toHaveCount(expected);
    expect(Math.abs((await handle.boundingBox())!.y - place)).toBeLessThanOrEqual(1);
    await expect(octave.message).toBeFocused();
    await page.keyboard.type("!");
  }
  await expect(octave.message).toHaveValue("Still writing!!!");

  // The button goes away with the last page, and the keyboard stays in the conversation.
  await page.getByRole("button", { name: "Show earlier messages" }).focus();
  await page.keyboard.press("Enter");
  await expect(articles).toHaveCount(126);
  await expect(thread(octave)).toBeFocused();
  await expect(page.getByRole("heading", { name: "Passenger types", level: 1 })).toBeAttached();
  await expect(page.getByRole("button", { name: "Show earlier messages" })).toHaveCount(0);

  // A reply that grows below does not pull a reader down.
  const reading = await thread(octave).evaluate((element) => element.scrollTop);
  const written = (await octave.reply.last().textContent())!.length;
  await octave.deliver(3);
  await expect.poll(async () => (await octave.reply.last().textContent())!.length).toBeGreaterThan(written);
  expect(Math.abs((await thread(octave).evaluate((element) => element.scrollTop)) - reading)).toBeLessThanOrEqual(1);
  await octave.quit();
});

test("reply duration follows one run from activity to its final byline", async ({ lab }) => {
  const octave = await lab.open("duration");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await ask(octave, "Check the layout.");
  const timer = page.locator("article[data-run]").last().locator(".run-duration");
  const capture = (name: string) => page.screenshot({ path: `test-reports/screenshots/duration-${name}.png` });
  await expect(timer).toHaveText(/^[1-9]\d*s$/);
  await capture("running");
  await timer.click();
  const panel = page.getByRole("dialog", { name: "Timing details" });
  await expect(panel).toContainText("Running");
  await capture("details");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await octave.finishLatest(4);
  await expect(page.locator(".byline .run-duration").last()).toBeVisible();
  const elapsed = await timer.innerText();
  await capture("completed");
  await page.reload();
  await expect(timer).toHaveText(elapsed);
  await ask(octave, "Check again.");
  await expect(page.locator("article[data-run] .run-duration")).toHaveCount(2);
  await expect(timer).toBeVisible();
  await stop(octave).click();
  await expect(page.locator(".status").last()).toContainText("Stopped");
  await expect(timer).toBeVisible();
  await capture("stopped");
});

test("the send shortcut sends, and Enter only adds lines", async ({ lab }) => {
  const octave = await lab.open("keys");
  const { page, message } = octave;
  const isMac = process.platform === "darwin";
  const shown = isMac ? "⌘Enter" : "Ctrl+Enter";
  const runs = () => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then(({ runs: all }) => all.length));
  await octave.row("Octave", "Agent diagnostics").click();

  await message.fill("One");
  await expect(send(octave)).toHaveAttribute("title", `Send (${shown})`);
  await expect(send(octave).getByText(shown, { exact: true })).toBeVisible();
  await message.press("Enter");
  await page.keyboard.type("Two");
  await message.press("Shift+Enter");
  await page.keyboard.type("Three");
  await expect(message).toHaveValue("One\nTwo\nThree");
  await message.press(isMac ? "Control+Enter" : "Meta+Enter");
  await message.press("ControlOrMeta+Shift+Enter");
  expect(await runs()).toBe(1);
  await message.fill("One\nTwo\nThree");

  await test.step("an input method keeps its keys", async () => {
    const devtools = await page.context().newCDPSession(page);
    await message.press("End");
    await devtools.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
    // The real composition is open, so this is what the browser reports for its keys.
    const wasIgnored = await message.evaluate((element, mac) => {
      const view = element.ownerDocument.defaultView as unknown as { KeyboardEvent: new (type: string, init: object) => Event };
      return element.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", isComposing: true, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    }, isMac);
    expect(wasIgnored).toBe(true);
    await devtools.send("Input.insertText", { text: "日本" });
    await expect(message).toHaveValue("One\nTwo\nThree日本");
    expect(await runs()).toBe(1);
  });

  await octave.screenshot("23-shortcut");
  await message.press("ControlOrMeta+Enter");
  await expect(message).toHaveValue("");
  expect(await runs()).toBe(2);
  await expect(page.locator(".bubble")).toHaveText("One\nTwo\nThree日本", { useInnerText: true });

  await test.step("while the agent works, the same keys write and send to it", async () => {
    await message.fill("Shorter");
    await message.press("Enter");
    await message.press("Shift+Enter");
    await message.pressSequentially("please");
    await expect(message).toHaveValue("Shorter\n\nplease");
    await expect(send(octave)).toBeEnabled();
    await message.press("ControlOrMeta+Enter");
    await expect(message).toHaveValue("");
    await octave.finishLatest(4);
    await expect(page.locator(".bubble")).toHaveText(["One\nTwo\nThree日本", "Shorter\n\nplease"], { useInnerText: true });
    // It went to the same run.
    expect(await runs()).toBe(2);
    await message.fill("Next");
    await message.press("ControlOrMeta+Enter");
    await expect(message).toHaveValue("");
    expect(await runs()).toBe(3);
  });
  await octave.quit();
});

test("a narrow pane scrolls code and tables inside the reply", async ({ lab }) => {
  const octave = await openReplay(lab, "narrow");
  const { page, reply } = octave;
  await ask(octave, "What should checkout do without a type?");
  await expect(reply).toContainText("averylongaddress", { timeout: 15_000 });
  await expect(stop(octave)).toBeHidden();

  await resize(octave, 760, 600);
  const divider = page.getByRole("separator", { name: "Resize sidebar" });
  await divider.focus();
  for (let step = 0; step < 11; step += 1) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await page.getByRole("navigation", { name: "Workspace" }).boundingBox())!.width).toBeGreaterThan(400);
  await expect.poll(() => fromEnd(octave)).toBeLessThan(2);
  await test.step("a scroll that the browser makes while the pane changes its size does not leave the end", async () => {
    await thread(octave).evaluate(async (element) => {
      element.style.cssText = "flex: none; height: 200px";
      element.scrollTop -= 40;
      await new Promise((done) => setTimeout(done, 100));
      element.style.cssText = "";
    });
    await expect.poll(() => fromEnd(octave)).toBeLessThan(2);
  });
  const hint = page.locator(".composer [role=status]");
  await octave.message.fill("Wait");
  await expect(hint).toHaveText("");
  await expect(send(octave).locator("kbd")).toBeHidden();
  expect(await hint.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  expect(await thread(octave).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  for (const wide of [reply.locator("pre"), reply.locator(".table")]) expect(await wide.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  const pane = (await page.getByRole("main").boundingBox())!;
  for (const part of [send(octave), octave.message, reply]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
  }
  await thread(octave).evaluate((element) => (element.scrollTop = 0));
  await octave.screenshot("24-narrow");
  await reply.locator("pre").scrollIntoViewIfNeeded();
  await octave.screenshot("25-narrow-code");
  await reply.getByRole("link", { name: "the fare rules" }).click();
  const card = (await page.getByRole("dialog", { name: "Link address" }).boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(760);
  await octave.screenshot("26-narrow-link");
  await octave.quit();
});

test("sent pictures download the original upload", async ({ lab }) => {
  const octave = await openReplay(lab, "upload");
  const { page } = octave;
  const bytes = picture(160, [71, 145, 126]);
  const choice = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await (await choice).setFiles({ name: "avatar.png", mimeType: "image/png", buffer: bytes });
  await expect(page.getByRole("button", { name: "Remove avatar.png" })).toBeVisible();
  await octave.message.fill("Review the avatar");
  await send(octave).click();
  await expect(octave.message).toHaveValue("");
  await page.getByRole("button", { name: "Preview avatar.png" }).click();
  const copy = join(lab.root, "avatar-copy.png");
  await octave.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, copy);
  const preview = page.getByRole("dialog", { name: "Image preview" });
  await preview.getByRole("button", { name: "Download avatar.png" }).click();
  await expect(preview.getByRole("status")).toHaveText("Saved");
  expect(readFileSync(copy)).toEqual(bytes);
  await octave.screenshot("session-upload");
});

test("attachments preserve the draft and the bytes of pasted and picked files", async ({ lab }) => {
  const octave = await openReplay(lab, "attachments");
  const { message, page } = octave;
  await message.fill("Compare these");
  await message.evaluate((field) => {
    const view = globalThis as any;
    const clipboardData = new view.DataTransfer();
    clipboardData.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
    field.dispatchEvent(new view.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(page.getByRole("button", { name: "Remove image.png" })).toBeVisible();
  await expect(message).toHaveValue("Compare these");
  const choice = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await (await choice).setFiles(["first", "second", "discard"].map((text) => ({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) })));
  const notes = page.getByRole("button", { name: "Remove notes.txt" });
  await expect(notes).toHaveCount(3);
  await notes.last().click();
  await message.fill("Edited text  ");
  const data = join(octave.launch.profile.root, "data");
  const originals = () => readdirSync(join(data, "attachments"));
  expect(originals()).toHaveLength(4);
  await octave.quit();

  const reopened = await openReplay(lab, "attachments");
  expect(originals()).toHaveLength(3);
  await expect(reopened.message).toHaveValue("Edited text  ");
  await expect(reopened.page.getByRole("button", { name: "Remove notes.txt" })).toHaveCount(2);
  const draft = await reopened.page.evaluate(async id => (await (globalThis as unknown as Window).octave.getWorkspace()).drafts[id]!, fixtureIds.diagnostics);
  const paths = draft.split("\n").slice(1).map((line) => JSON.parse(line.slice("Attachment: ".length)) as string);
  expect(paths.every((path) => path.startsWith(".octave/attachments/"))).toBe(true);
  await send(reopened).click();
  await expect(reopened.message).toHaveValue("");
  await expect(reopened.page.locator(".composer .attachment-list")).toHaveCount(0);
  const folder = join(octave.launch.profile.root, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace");
  await expect.poll(() => paths.map((path) => readFileSync(join(folder, path)))).toEqual([Buffer.from([137, 80, 78, 71]), Buffer.from("first"), Buffer.from("second")]);
  const copy = join(lab.root, "notes-copy");
  await reopened.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, copy);
  await reopened.page.getByRole("button", { name: "notes.txt", exact: true }).first().click();
  await reopened.page.getByRole("button", { name: "Download notes.txt" }).click();
  await expect(reopened.page.getByRole("complementary", { name: "File preview" })).toContainText("Saved");
  expect(readFileSync(copy, "utf8")).toBe("first");
  await reopened.quit();
  const afterSend = await openReplay(lab, "attachments");
  expect(originals()).toHaveLength(3);
  await afterSend.quit();
});

test("saved Brainstorm links reopen an existing brief without another turn", async ({ lab }) => {
  const file = join(lab.root, "profiles", "brief", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "implementation-review.md");
  const octave = await openReplay(lab, "brief", `[Relative](implementation-review.md) and [Absolute](${encodeURI(file)})`);
  await ask(octave, "Show me the brief");
  await expect(octave.reply.getByRole("button", { name: "Relative" })).toBeVisible();
  writeFileSync(file, "Existing brief");
  await octave.quit();
  const reopened = await openReplay(lab, "brief");
  for (const name of ["Relative", "Absolute"]) {
    await reopened.reply.getByRole("button", { name }).click();
    await expect(reopened.page.getByRole("complementary", { name: "File preview" })).toContainText("Existing brief");
    await reopened.page.getByRole("button", { name: "Close file preview" }).click();
  }
  await reopened.quit();
});

test("local file references open a side pane and image thumbnails enlarge", async ({ lab }) => {
  const root = createApp(join(lab.root, "shop"));
  const archive = Buffer.alloc(maxImageBytes + 1, 0x85);
  writeFileSync(join(root, "export.bin"), archive);
  writeFileSync(join(root, "broken.mp4"), "unplayable");
  const octave = await openReplay(lab, "previews", [
    "[Archive](export.bin) [Clip](clip.webm) [Broken](broken.mp4)",
    "See [the card](src/components/ApprovalCard.tsx#L6), README.md and `src/lib/types.ts:1`.",
    "![Logo](sandbox:" + encodeURI(root) + "/logo.png)",
    "Outside: [private](../other.txt)",
    "```\nREADME.md\n```",
  ].join("\n\n"));
  const { page, reply } = octave;
  await octave.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, root);
  await page.evaluate(async ([id, path]) => {
    const { review } = (globalThis as unknown as Window).octave;
    await review.chooseRepository();
    await review.saveRepositories(id, [path]);
  }, [fixtureIds.octave, root] as const);
  await ask(octave, "Show me the card");
  const pane = page.getByRole("complementary", { name: "File preview" });
  await reply.getByRole("button", { name: "the card" }).click();
  await expect(pane.locator("mark")).toContainText("isExpired");
  await expect(reply.getByRole("button", { name: /Download/ })).toHaveCount(0);
  const copy = join(lab.root, "renamed");
  await octave.app.evaluate(({ dialog, app }, destination) => {
    const names = ["ApprovalCard.tsx", "export.bin", "export.bin"];
    dialog.showSaveDialog = async (...args: unknown[]) => {
      const options = args.at(-1) as { defaultPath: string };
      if (options.defaultPath !== app.getPath("downloads") + "/" + names.shift()) throw new Error("Unexpected default destination");
      return { canceled: names.length === 1, filePath: destination };
    };
  }, copy);
  await pane.getByRole("button", { name: "Download ApprovalCard.tsx" }).click();
  await expect(pane.getByRole("status")).toHaveText("Saved");
  const card = readFileSync(join(root, "src/components/ApprovalCard.tsx"));
  expect(readFileSync(copy)).toEqual(card);
  await reply.getByRole("button", { name: "Archive" }).click();
  const download = pane.getByRole("button", { name: "Download export.bin" });
  await download.click();
  await expect(download).toBeEnabled();
  expect(readFileSync(copy)).toEqual(card);
  await expect(pane).toContainText("Too large to show");
  await page.mouse.move(10, 10);
  await octave.screenshot("session-binary");
  await download.click();
  await expect(pane.getByRole("status")).toHaveText("Saved");
  expect(readFileSync(copy).equals(archive)).toBe(true);
  await reply.getByRole("button", { name: "Broken" }).click();
  await expect(pane).toContainText("Playback unavailable");
  await expect(pane.getByRole("button", { name: "Download broken.mp4" })).toBeEnabled();
  await octave.screenshot("session-video-error");
  const clip = await page.evaluate(async () => {
    const view = globalThis as any;
    const canvas = view.document.createElement("canvas");
    const context = canvas.getContext("2d");
    const recorder = new view.MediaRecorder(canvas.captureStream(12), { mimeType: "video/webm;codecs=vp8" });
    const data = new Promise<number[]>(resolve => {
      recorder.ondataavailable = async (event: any) => resolve(Array.from(new Uint8Array(await event.data.arrayBuffer())));
    });
    recorder.start();
    for (let frame = 0; frame < 12; frame++) {
      context.fillStyle = frame % 2 ? "#5945b6" : "#357960";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    recorder.stop();
    return data;
  });
  writeFileSync(join(root, "clip.webm"), Buffer.from(clip));
  await reply.getByRole("button", { name: "Clip", exact: true }).click();
  const player = pane.locator("video");
  await expect(player).toHaveJSProperty("paused", true);
  await player.evaluate(video => (video as any).play());
  await expect(player).toHaveJSProperty("paused", false);
  await player.evaluate(video => (video as any).pause());
  await player.evaluate(video => { (video as any).currentTime = 0.3; });
  await expect.poll(() => player.evaluate(video => (video as any).currentTime)).toBeCloseTo(0.3);
  await octave.screenshot("session-video");
  await player.evaluate(video => (video as any).requestFullscreen());
  await expect.poll(() => page.evaluate(() => (globalThis as any).document.fullscreenElement?.tagName)).toBe("VIDEO");
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => (globalThis as any).document.fullscreenElement)).toBeNull();
  const previous = await player.elementHandle();
  await player.evaluate(video => (video as any).play());
  await reply.getByRole("button", { name: "the card" }).click();
  await expect(player).toHaveCount(0);
  expect(await previous!.evaluate(video => (video as any).paused)).toBe(true);
  await test.step("each discussion remembers its own file", async () => {
    await page.evaluate(async ([project, agent]) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.createDiscussion("discussion-second", project, "Other files");
      await bridge.chooseAgent("discussion-second", agent);
    }, [fixtureIds.octave, claude] as const);
    await octave.row("Octave", "Other files").click();
    await expect(pane).toHaveCount(0);
    await ask(octave, "Show me the readme");
    await reply.getByRole("button", { name: "README.md" }).click();
    await expect(pane.locator("pre")).toContainText("# App");
    await octave.row("Octave", "Agent diagnostics").click();
    await expect(pane.locator("mark")).toContainText("isExpired");
    await octave.row("Octave", "Other files").click();
    await expect(pane.locator("pre")).toContainText("# App");
    await octave.row("Octave", "Agent diagnostics").click();
  });
  await reply.getByRole("button", { name: "README.md" }).click();
  await expect(pane.locator("pre")).toContainText("# App");
  await reply.getByRole("button", { name: "src/lib/types.ts:1" }).click();
  await expect(pane.locator("mark")).toContainText("interface Props");
  await reply.getByRole("button", { name: "private" }).click();
  await expect(pane).toContainText("File not found");
  await pane.getByRole("button", { name: "Close file preview" }).click();
  await expect(pane).toHaveCount(0);
  await test.step("Escape closes the pane, after whatever is open in front of it", async () => {
    await reply.getByRole("button", { name: "README.md" }).click();
    await expect(pane.locator("pre")).toContainText("# App");
    await octave.screenshot("file-pane-open");

    await page.getByRole("button", { name: "Discussion menu" }).click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await expect(pane).toBeVisible();

    await page.getByRole("button", { name: "Discussion menu" }).click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Discussion name" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("textbox", { name: "Discussion name" })).toHaveCount(0);
    await expect(pane).toBeVisible();

    await reply.getByRole("button", { name: "Enlarge logo.png" }).click();
    await expect(page.getByRole("dialog", { name: "Image preview" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Image preview" })).toHaveCount(0);
    await expect(pane).toBeVisible();

    const row = await octave.row("Octave", "Agent diagnostics").boundingBox();
    await page.mouse.move(row!.x + 20, row!.y + row!.height / 2);
    await page.mouse.down();
    await page.mouse.move(row!.x + 20, row!.y + row!.height / 2 + 30, { steps: 5 });
    await expect(page.locator(".discussion-list[data-moving]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".discussion-list[data-moving]")).toHaveCount(0);
    await page.mouse.up();
    await expect(pane).toBeVisible();

    await octave.message.fill("Keep these words");
    await octave.message.press("ArrowLeft");
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(octave.message).toHaveValue("Keep these words");
    await expect(octave.message).toBeFocused();
    await page.keyboard.type("!");
    await expect(octave.message).toHaveValue("Keep these word!s");
    await octave.screenshot("file-pane-closed-with-escape");
  });
  await reply.getByRole("button", { name: "Enlarge logo.png" }).click();
  const dialog = page.getByRole("dialog", { name: "Image preview" });
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth", 160);
  const displayed = readFileSync(join(root, "logo.png"));
  writeFileSync(join(root, "logo.png"), picture(48, [123, 51, 176]));
  const saved = join(lab.root, "saved.png");
  await octave.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, saved);
  await dialog.getByRole("button", { name: "Download logo.png" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  expect(readFileSync(saved)).toEqual(displayed);
  await octave.screenshot("saved-image");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("a session citation previews its closed discussion, and opens it from there", async ({ lab }) => {
  const octave = await openReplay(lab, "citation", "See [the original discussion](#session-discussion-tabs), [an earlier draft](#session-missing) or [the outline](#session-empty).");
  const prompt = "Can we bring back the last tab I closed, even if I’ve switched projects since then?";
  await octave.page.evaluate(async ({ project, prompt, claude }) => {
    const { octave } = globalThis as unknown as Window;
    await octave.createDiscussion("empty", project, "Restore closed tabs");
    await octave.closeDiscussion("empty");
    await octave.createDiscussion("discussion-tabs", project, "Reopening tabs with the keyboard");
    await octave.submitMessage("discussion-tabs", "tabs-request", prompt, claude);
  }, { project: fixtureIds.octave, prompt, claude });
  await ask(octave, "Where did we discuss the shortcut?");
  const link = octave.reply.getByRole("link", { name: "the original discussion" });
  const missing = octave.reply.getByRole("link", { name: "an earlier draft" });
  const tip = octave.page.getByRole("tooltip");
  await expect(link).toBeVisible();
  await link.hover();
  await expect(tip).toContainText(prompt);
  await expect(tip).not.toContainText("Closed");
  await octave.screenshot("session-open");
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.closeDiscussion("discussion-tabs"));
  await expect(tip).toContainText("Closed");
  await tip.hover();
  await expect(tip).toContainText("Reopening tabs with the keyboard");
  await octave.reply.getByRole("link", { name: "the outline" }).hover();
  await expect(tip).toHaveText(/Brainstorm session\s*Closed\s*Restore closed tabs$/);
  await octave.screenshot("session-empty");
  await missing.click();
  await expect(tip).toHaveText("Session unavailable");
  await expect(octave.page.getByRole("dialog", { name: "Link address" })).toBeHidden();
  await octave.screenshot("session-unavailable");
  await missing.press("Shift+Tab");
  await expect(link).toBeFocused();
  await expect(link).toHaveAccessibleDescription(/Brainstorm session.*Closed.*First prompt.*Can we bring back/);
  await expect(octave.row("Octave", "Reopening tabs with the keyboard")).toBeHidden();
  await octave.screenshot("session-citation");
  await expect(tip).toContainText(prompt);
  await link.press("Escape");
  await expect(tip).toBeHidden();
  await expect(link).toBeFocused();
  await link.press("Enter");
  const open = octave.page.getByRole("complementary", { name: "Session preview" }).getByRole("button", { name: "Open discussion" });
  await expect(open).toBeFocused();
  await expect(octave.row("Octave", "Reopening tabs with the keyboard")).toBeHidden();
  await open.press("Enter");
  await expect(octave.page.getByRole("heading", { name: "Reopening tabs with the keyboard" })).toBeVisible();
  await octave.screenshot("session-opened");
});

test("external images load by themselves and outlive their files", async ({ lab }) => {
  const folder = join(lab.settings("external-loads").profile.root, "tmp");
  const early = join(folder, "early.png");
  const late = join(folder, "late.png");
  const reply = `Here is the first draft:\n\n![Early](${encodeURI(early)})\n\nThe second one follows:\n\n![Late](${encodeURI(late)})\n\n${"The drafts share one layout and differ only in color. ".repeat(100)}`;
  const octave = await openReplay(lab, "external-loads", reply);
  mkdirSync(folder, { recursive: true });
  writeFileSync(early, picture(160, [71, 145, 126]));
  await ask(octave, "Show me the drafts");
  await expect(octave.reply.getByRole("button", { name: "Enlarge early.png" })).toBeVisible();
  // The agent names this one before it creates it.
  await expect(octave.reply.getByText("Late (image unavailable)")).toBeVisible();
  await expect(stop(octave)).toBeVisible();
  writeFileSync(late, picture(120, [123, 51, 176]));
  await expect(stop(octave)).toBeHidden({ timeout: 30_000 });
  await expect(octave.reply.getByRole("button", { name: "Enlarge late.png" })).toBeVisible();
  await expect(octave.page.getByText("Load and keep image")).toHaveCount(0);
  await thread(octave).evaluate((element) => { element.scrollTop = 0; });
  await octave.screenshot("external-loaded");
  await octave.quit();

  rmSync(early);
  rmSync(late);
  const again = await lab.open("external-loads");
  await again.row("Octave", "Agent diagnostics").click();
  await expect(again.page.getByRole("button", { name: "Enlarge early.png" }).locator("img")).toHaveJSProperty("naturalWidth", 160);
  await expect(again.page.getByRole("button", { name: "Enlarge late.png" }).locator("img")).toHaveJSProperty("naturalWidth", 120);
  await thread(again).evaluate((element) => { element.scrollTop = 0; });
  await again.screenshot("external-after-restart");
});

test("external image references explain temporary cleanup and retry into the discussion", async ({ lab }) => {
  const path = join(lab.settings("external").profile.root, "tmp", "draft image.png");
  const octave = await openReplay(lab, "external", `![Draft](${encodeURI(path)})`);
  await ask(octave, "Show me the draft");
  const pane = octave.page.getByRole("complementary", { name: "File preview" });
  const missing = octave.reply.getByRole("button", { name: "Draft (image unavailable)" });
  await missing.hover();
  const tip = octave.page.getByRole("group", { name: "File location" });
  await expect(tip).toContainText("draft image.png");
  await expect(tip).toContainText("Nothing found at this path.");
  await octave.screenshot("external-unavailable");
  await missing.click();
  await expect(pane.locator("code")).toHaveText(path);
  await expect(pane).toContainText("removed automatically");
  await octave.screenshot("temporary-image");
  const retry = pane.getByRole("button", { name: "Retry" });
  mkdirSync(path);
  await retry.click();
  await expect(pane).toContainText("restricted location");
  await octave.screenshot("restricted-image");
  rmSync(path, { recursive: true });
  writeFileSync(path, Buffer.alloc(maxOpenedImageBytes + 1));
  await retry.click();
  await expect(pane).toContainText("preview limit");
  await octave.screenshot("large-image");
  chmodSync(path, 0);
  await retry.click();
  await expect(pane).toContainText("permission");
  await octave.screenshot("denied-image");
  chmodSync(path, 0o600);
  writeFileSync(path, "plain text");
  await retry.click();
  await expect(pane).toContainText("invalid");
  await octave.screenshot("invalid-image");
  // A truncated image passes the signature check but fails Chromium decoding.
  writeFileSync(path, picture(48, [123, 51, 176]).subarray(0, 12));
  await retry.click();
  await expect(octave.reply.getByText("image unavailable", { exact: false })).toBeVisible();
  await expect(pane).toContainText("invalid");
  writeFileSync(path, picture(48, [123, 51, 176]));
  await retry.click();
  await expect(pane.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await expect(octave.reply.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await octave.screenshot("recovered-image");
});

test("background check stays visible through idle, interruption and retry", async ({ lab }) => {
  const octave = await openReplay(lab, "checks", "The check passed.");
  addBackgroundCheck(join(lab.root, "recordings"), 0);
  const { page } = octave;
  const capture = (name: string) => page.screenshot({ path: `test-reports/screenshots/check-${name}.png` });
  await ask(octave, "Run the tests in the background.");
  const row = page.locator(".check").first();
  await expect(row.locator("summary")).toContainText("pnpm test");
  await expect(row.locator("pre")).toBeHidden();
  const working = page.locator('.projects .discussion[aria-current="true"] [data-status="Working"]');
  await expect(working).toContainText("0:01");
  await expect(working.locator("svg")).toBeVisible();
  await expect(working.getByRole("img", { name: "Claude Code" })).toBeVisible();
  await capture("running");
  await row.locator("summary").click();
  await expect(row.locator("pre")).toHaveText("Running 12 tests");
  await capture("output");
  await row.locator("summary").click();
  await stop(octave).click();
  await expect(row).toContainText("Result unknown");
  const frozen = await row.locator(".elapsed").innerText();
  await capture("interrupted");
  await page.getByRole("button", { name: "Run check again" }).click();
  await expect(page.locator(".check").nth(1)).toContainText("0:00");
  await expect(page.locator(".check").nth(1)).toContainText("Passed", { timeout: 8000 });
  await expect(page.getByText("The check passed.")).toBeVisible();
  await expect(row.locator(".elapsed")).toHaveText(frozen);
  await capture("passed");
});

test("failed background check includes the automatic report", async ({ lab }) => {
  const octave = await openReplay(lab, "failed-check", "One test failed.");
  addBackgroundCheck(join(lab.root, "recordings"), 1);
  await ask(octave, "Run the tests in the background.");
  await expect(octave.page.getByText("One test failed.")).toBeVisible();
  await expect(octave.page.locator(".check summary")).toContainText("Failed");
  await expect(stop(octave)).toBeHidden();
  await octave.page.screenshot({ path: "test-reports/screenshots/check-failed.png" });
});
