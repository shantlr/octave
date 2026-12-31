import { circlePreview } from "../support/studio.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { delayNextComment } from "../support/comment-save.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";
import { choose, field as select } from "../support/select.ts";
import { expectNear } from "../support/near.ts";

type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const preview = (octave: Instance, label: string) => octave.page.frameLocator(`iframe[title="Preview of ${label}"]`);
const surface = (octave: Instance) => octave.page.getByRole("application", { name: "Comment on the mockup" });
const trail = (octave: Instance) => octave.page.locator(".comment-trail span");
const card = (octave: Instance) => studio(octave).getByRole("dialog", { name: /^Comment on/ });
const field = (octave: Instance) => octave.page.getByRole("textbox", { name: "Comment on element" });
const pins = (octave: Instance) => octave.page.locator(".comment-pin");
const chips = (octave: Instance) => octave.page.getByRole("list", { name: "Comments in this draft" }).getByRole("listitem");

const page = `<!doctype html><html><head><title>Cash flow</title><style>
* { box-sizing: border-box } body { margin: 0; font: 14px/1.5 system-ui; color: #163d39; background: #fff }
main { padding: 24px } h1 { margin: 0 0 16px; font-size: 24px }
.cards { display: grid; grid-template-columns: 1fr 1fr; gap: 40px }
.card { border: 1px solid #dfe8e4; border-radius: 12px; padding: 20px; background: #f0f8f4 }
.shell { align-self: start } .card b { display: block; width: max-content; font-size: 22px } .card em { font-style: normal; color: #198060 }
button { display: inline-flex; gap: 10px; align-items: center; margin: 20px 0; padding: 14px 24px; font: inherit }
button svg { pointer-events: none }
.ghost { position: absolute; inset: 0; opacity: 0; pointer-events: none }
.veil { position: absolute; inset: 0; pointer-events: none }
canvas { display: block; width: 200px; height: 100px; background: #e8efeb } .late { margin-top: 20px; height: 900px }
</style></head><body><main>
<h1>Cash flow</h1>
<div class="cards"><div class="card" data-label="Balance card"><span>Total balance</span><b>$48,250</b><em>12.4%</em></div><div class="shell"><div class="card income-card">Income<b>$16,840</b></div></div></div>
<button id="export"><svg width="20" height="20" viewBox="0 0 20 20"><path d="M2 10h16M10 2v16" stroke="black" stroke-width="3"/></svg>Export</button>
<svg id="chart" width="300" height="60"><path id="income" d="M0 30H300" stroke="green" stroke-width="8"/><path id="costs" d="M0 50H300" stroke="orange" stroke-width="8"/></svg>
<canvas></canvas><div class="late"></div>
</main><div class="ghost">A closed dialog</div><div class="veil"></div><script src="script.js"></script></body></html>`;
const script = `let clicks = 0;
document.querySelector("#export").onclick = () => { clicks += 1; document.title = "clicked " + clicks; };
const row = document.createElement("p"); row.textContent = "Made by a script"; document.querySelector(".late").append(row);
// A page can pretend to be the Studio. Without a click of the person, that does nothing.
setInterval(() => parent.postMessage({ octaveStudio: { type: "picked", target: { trail: ["Forged"], selector: "body", words: null, point: null, snippet: "<body>" } } }, "*"), 50);
const keys = setInterval(() => parent.postMessage({ octaveStudio: { type: "toggle" } }, "*"), 50);
addEventListener("pointerdown", () => clearInterval(keys));`;

async function openFile(lab: Lab, name: string) {
  const octave = await lab.open(name);
  await octave.row("Octave", "Agent diagnostics").click();
  const folder = join(lab.root, "profiles", name, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "cash", "v1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), page);
  writeFileSync(join(folder, "script.js"), script);
  writeFileSync(join(folder, "design.json"), JSON.stringify({ title: "Cash flow" }));
  await octave.message.fill("Make a cash flow page");
  await send(octave);
  await octave.page.locator(".reply-designs button").first().click();
  await expect(preview(octave, "A1").getByText("Made by a script")).toBeAttached();
  return { octave, folder };
}

async function send(octave: Instance) {
  const count = await octave.page.locator(".bubble").count();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(count + 1);
  await octave.finishLatest(4);
}

/** How often the button of the page was pressed. */
const clicks = (octave: Instance) => preview(octave, "A1").locator("html").evaluate((root) => Number(/\d+/.exec((root as unknown as { ownerDocument: { title: string } }).ownerDocument.title)?.[0] ?? 0));

/** A point of an element in the page, from its upper left corner or from its middle. */
async function spot(octave: Instance, selector: string, from?: { x: number; y: number }) {
  const { x, y, width, height } = (await preview(octave, "A1").locator(selector).boundingBox())!;
  return from ? { x: x + from.x, y: y + from.y } : { x: x + width / 2, y: y + height / 2 };
}

async function hover(octave: Instance, selector: string, from?: { x: number; y: number }) {
  const { x, y } = await spot(octave, selector, from);
  await octave.page.mouse.move(x, y);
}

async function comment(octave: Instance, selector: string, words: string, from?: { x: number; y: number }) {
  const { x, y } = await spot(octave, selector, from);
  await octave.page.mouse.click(x, y);
  await expect(field(octave)).toBeFocused();
  await octave.page.keyboard.type(words);
  await inStudio(octave, "Close comment").click();
  await expect(card(octave)).toHaveCount(0);
}

test("parts of a component and the whole of it take comments, which can be sent separately", async ({ lab }) => {
  const { octave } = await openFile(lab, "elements");
  const { keyboard, mouse } = octave.page;

  await test.step("the page works as before until someone comments, and then nothing in it is pressed", async () => {
    await expect(surface(octave)).toHaveCount(0);
    await paneSettled(octave.page);
    // Let Chromium install the new frame's hit region. A premature click focuses only the
    // iframe element, leaving the fixture's forged shortcut running over the next click.
    await octave.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
    await preview(octave, "A1").locator("#export").click();
    await expect.poll(() => clicks(octave)).toBeGreaterThan(0);
    // The page has the focus now, and passes the key on.
    await keyboard.press("c");
    await expect(surface(octave)).toBeFocused();
    await expect(inStudio(octave, "Comment")).toHaveAttribute("aria-pressed", "true");
    await expect(preview(octave, "A1").locator("body > script")).toHaveCount(1);
  });

  await test.step("what the pointer is on gets selected: text, icon, button, card, gap, line", async () => {
    await hover(octave, "[data-label] b");
    await expect(trail(octave)).toHaveText([/^Cash flow$|^Cards$/, "Balance card", "$48,250"]);
    await octave.screenshot("80-part");
    await hover(octave, "[data-label]", { x: 6, y: 6 });
    await expect(trail(octave).last()).toHaveText("Balance card");
    await octave.screenshot("81-whole");
    // The icon lets the pointer through in the page itself.
    await hover(octave, "#export svg", { x: 3, y: 3 });
    await expect(trail(octave).last()).toHaveText("Icon");
    await expect(trail(octave).nth(1)).toHaveText("Export");
    await hover(octave, "#export", { x: 5, y: 5 });
    await expect(trail(octave)).toHaveText(["Page", "Export"]);
    await hover(octave, "#export", { x: 80, y: (await preview(octave, "A1").locator("#export").boundingBox())!.height / 2 });
    await expect(trail(octave)).toHaveText(["Page", "Export", "Text “Export”"]);
    await hover(octave, "#income");
    await expect(trail(octave).last()).toHaveText("Income");
    await hover(octave, ".cards", { x: (await preview(octave, "A1").locator(".cards").boundingBox())!.width / 2, y: 20 });
    await expect(trail(octave).last()).toHaveText("Cards");
    // The box around exactly the same place is left out.
    await hover(octave, ".income-card", { x: 6, y: 6 });
    await expect(trail(octave).last()).toHaveText("Income card");
    await expect(trail(octave).nth(-2)).toHaveText("Cards");
  });

  await test.step("the arrow keys go around and into an element", async () => {
    await hover(octave, "[data-label] b");
    await expect(trail(octave).last()).toHaveText("$48,250");
    await keyboard.press("ArrowUp");
    await expect(trail(octave).last()).toHaveText("Balance card");
    await keyboard.press("ArrowDown");
    await expect(trail(octave).last()).toHaveText("$48,250");
    await keyboard.press("ArrowRight");
    await expect(trail(octave).last()).toHaveText("12.4%");
    await keyboard.press("ArrowLeft");
    await keyboard.press("ArrowLeft");
    await expect(trail(octave).last()).toHaveText("Total balance");
  });

  await test.step("a part and its card each get their own comment", async () => {
    await comment(octave, "[data-label] b", "Show cents");
    await expect(pins(octave)).toHaveText(["1"]);
    await hover(octave, "[data-label]", { x: 6, y: 6 });
    await mouse.down();
    await mouse.up();
    await expect(card(octave)).toHaveAccessibleName("Comment on Balance card");
    await keyboard.type("Less padding");
    await octave.screenshot("82-editor");
    await inStudio(octave, "Close comment").click();
    await comment(octave, "#export", "Say what it exports", { x: 5, y: 5 });
    await comment(octave, "canvas", "This corner is empty", { x: 50, y: 75 });
    await expect(pins(octave)).toHaveText(["1", "2", "3", "4"]);
    await expect(chips(octave)).toHaveText([/A1 · \$48,250\s*Show cents/, /A1 · Balance card\s*Less padding/, /A1 · Export\s*Say what/, /A1 · Drawing\s*This corner/]);
    await octave.screenshot("83-pins");
    const { designComments } = await workspace(octave);
    expect(designComments.map(({ target }) => "selector" in target && [target.selector, target.words?.text ?? null, target.point])).toEqual([
      ["body > main > div:nth-of-type(1) > div:nth-of-type(1) > b", null, null],
      ["body > main > div:nth-of-type(1) > div:nth-of-type(1)", null, null],
      ["#export", null, null],
      ["body > main > canvas", null, { x: 25, y: 75 }],
    ]);
    // The page sent forged targets the whole time.
    expect(JSON.stringify(designComments)).not.toContain("Forged");
  });

  await test.step("a pin can be changed and deleted, and Escape throws only the change away", async () => {
    await pins(octave).nth(1).click();
    await expect(field(octave)).toHaveValue("Less padding");
    await field(octave).fill("Much less padding");
    await keyboard.press("Escape");
    await expect(card(octave)).toHaveCount(0);
    await expect(surface(octave)).toBeFocused();
    await pins(octave).nth(1).click();
    await field(octave).fill("Half the padding");
    await inStudio(octave, "Close comment").click();
    await expect(chips(octave).nth(1)).toContainText("Half the padding");
    await pins(octave).nth(2).click();
    await inStudio(octave, "Delete").click();
    await expect(pins(octave)).toHaveText(["1", "2", "3"]);
  });

  await test.step("pins stay on their elements while the page scrolls", async () => {
    const before = (await pins(octave).first().boundingBox())!;
    await hover(octave, "h1");
    await mouse.wheel(0, 40);
    await expect.poll(async () => Math.abs(before.y - (await pins(octave).first().boundingBox())!.y - 40)).toBeLessThanOrEqual(1);
    await mouse.wheel(0, 2000);
    await expect(pins(octave)).toHaveCount(0);
    await chips(octave).first().getByRole("button", { name: /^Open comment/ }).click();
    await expect(pins(octave).first()).toBeVisible();
    await expect(card(octave)).toHaveAccessibleName("Comment on $48,250");
    await keyboard.press("Escape");
  });

  await test.step("⌘Enter sends only this note and leaves the draft alone", async () => {
    await octave.message.fill("Keep the colors.");
    await pins(octave).first().click();
    await keyboard.press("ControlOrMeta+Enter");
    await expect(octave.page.locator(".bubble")).toHaveCount(2);
    const { entries, designComments } = await workspace(octave);
    expect(designComments).toHaveLength(2);
    const text = entries.findLast(({ role }) => role === "user")!.text;
    expect(text).toContain("Mockup A1 “Cash flow” (./studio/cash/v1/index.html), element “");
    expect(text).toContain("› Balance card › $48,250”\nSelector: ` body > main > div:nth-of-type(1) > div:nth-of-type(1) > b `\n\n```html\n<b>$48,250</b>\n```\n\nShow cents");
    expect(text).not.toMatch(/Keep the colors|Half the padding|This corner/);
    await expect(octave.message).toHaveValue("Keep the colors.");
    await expect(pins(octave)).toHaveCount(2);
    await expect(octave.page.locator(".bubble").last().getByRole("figure")).toHaveText(/Show cents/);
    await octave.finishLatest(4);
    await send(octave);
    const next = (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;
    expect(next).toContain("Keep the colors.");
    // Whatever still waits goes along with the message, and nothing twice.
    expect(next).toMatch(/Half the padding[^]*This corner is empty/);
    expect(next).not.toContain("Show cents");
    await expect(chips(octave)).toHaveCount(0);
    await octave.screenshot("84-sent");
  });

  await test.step("Escape ends it, and the page takes clicks again", async () => {
    await surface(octave).focus();
    await keyboard.press("Escape");
    await expect(surface(octave)).toHaveCount(0);
    const before = await clicks(octave);
    await preview(octave, "A1").locator("#export").click();
    await expect.poll(() => clicks(octave)).toBe(before + 1);
  });
});

test("a comment outlives a restart, a page that changes and a page that goes", async ({ lab }) => {
  const { octave, folder } = await openFile(lab, "changes");
  await inStudio(octave, "Comment").click();
  await comment(octave, "[data-label] b", "Show cents");
  await comment(octave, "#export", "Say what it exports", { x: 5, y: 5 });
  await octave.quit();

  const again = await lab.open("changes");
  await again.row("Octave", "Agent diagnostics").click();
  await expect(chips(again)).toHaveCount(2);
  await chips(again).last().getByRole("button", { name: /^Open comment/ }).click();
  await expect(field(again)).toHaveValue("Say what it exports");
  await expect(pins(again)).toHaveCount(2);
  await again.page.keyboard.press("Escape");

  // The amount becomes another one, so the comment on it must not move there. The button is as it was.
  writeFileSync(join(folder, "index.html"), page.replace("$48,250", "$2"));
  await again.page.evaluate(async (id) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const { defaultAgent } = await bridge.getWorkspace();
    await bridge.submitMessage(id, "without-comments", "Another amount", defaultAgent!, { text: "", commentIds: [] });
  }, fixtureIds.diagnostics);
  await again.finishLatest(4);
  await expect(preview(again, "A1").locator("[data-label] b")).toHaveText("$2");
  await expect(pins(again)).toHaveCount(1);
  await expect(pins(again)).toHaveAccessibleName(/on Export/);
  await chips(again).first().getByRole("button", { name: /^Open comment/ }).click();
  await expect(card(again)).toContainText("This element is not on the page any more.");
  await again.screenshot("85-lost");
  await again.page.keyboard.press("Escape");

  rmSync(join(folder, ".."), { recursive: true });
  await again.page.evaluate(async (id) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const { defaultAgent } = await bridge.getWorkspace();
    await bridge.submitMessage(id, "page-gone", "Remove it", defaultAgent!, { text: "", commentIds: [] });
  }, fixtureIds.diagnostics);
  await again.finishLatest(4);
  await expect(chips(again).first().getByRole("button", { name: /^Open comment/ })).toBeDisabled();
  await expect(chips(again)).toHaveCount(2);
});

test("a pasted page without scripts takes comments and still runs nothing", async ({ lab }) => {
  const octave = await lab.open("pasted");
  const { keyboard } = octave.page;
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.page.evaluate(
    async ([discussionId, html]) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.designs.add({ revisionId: "pasted", discussionId: discussionId!, title: "Cash flow", html: html!, source: { kind: "paste" }, place: { type: "separate" } });
    },
    [fixtureIds.diagnostics, page.replace("<h1>", `<img src="data:," onerror="parent.reached = 1"><h1>`)],
  );
  await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await expect(octave.page.locator(".preview iframe")).toHaveAttribute("sandbox", "");
  await inStudio(octave, "Comment").click();
  await expect(octave.page.locator(".preview iframe")).toHaveAttribute("sandbox", "allow-same-origin");
  await comment(octave, "[data-label] b", "Show cents");
  await expect(pins(octave)).toHaveText(["1"]);
  expect(await octave.page.evaluate(() => (globalThis as unknown as { reached?: number }).reached)).toBeUndefined();

  await test.step("the agent never got this page, so it goes along with the comment", async () => {
    await expect(octave.page.getByRole("group", { name: "Selected mockup A1" })).toHaveCount(0);
    await pins(octave).first().click();
    await inStudio(octave, /^Send comment/).click();
    await expect(card(octave)).toHaveCount(0);
    await octave.finishLatest(4);
    const text = (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;
    expect(text).toMatch(/^Selected in the Studio: mockup A1 “Cash flow”\n\nThis is its page:\n\n```html\n<!doctype html>[^]*\n```\n\n---\n\nMockup A1 “Cash flow”, element “[^]*Show cents$/);
    await expect(octave.page.locator(".bubble").last()).not.toContainText("doctype");
    await expect(octave.page.locator(".bubble").last().getByRole("figure")).toHaveText(/Show cents/);
    await comment(octave, "[data-label] b", "Show cents again");
  });

  await test.step("a click elsewhere keeps the words, and the narrowest pane still has room for the note", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(840, 480));
    await hover(octave, "h1");
    // The empty layer over the whole page is not in the way.
    await expect(trail(octave).last()).toHaveText("Cash flow");
    await octave.page.mouse.down();
    await octave.page.mouse.up();
    await expect(field(octave)).toBeFocused();
    await keyboard.type("Shorter");
    const [inner, outer] = [(await card(octave).boundingBox())!, (await octave.page.locator(".preview").boundingBox())!];
    expect(inner.x).toBeGreaterThanOrEqual(outer.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
    await octave.screenshot("86-small");
    await octave.message.click();
    await expect(chips(octave)).toHaveCount(2);
    await expect(card(octave)).toHaveCount(0);
    await expect(octave.message).toBeFocused();
  });

  await test.step("leaving the mode brings the closed sandbox back", async () => {
    await inStudio(octave, "Comment").click();
    await expect(octave.page.locator(".preview iframe")).toHaveAttribute("sandbox", "");
  });
});

test("comment mode keeps the preview and the version tabs in place, and its button tells how it works", async ({ lab }) => {
  const octave = await lab.open("in-place");
  const { keyboard, mouse } = octave.page;
  const tip = octave.page.getByRole("tooltip").filter({ hasText: "Click an element." });
  const divider = octave.page.getByRole("separator", { name: "Resize Design Studio" });
  const paneWidth = async () => (await studio(octave).boundingBox())!.width;
  const add = (revisionId: string, html: string, baseId?: string) => octave.page.evaluate(
    async ([discussionId, id, markup, base]) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.designs.add({ revisionId: id!, discussionId: discussionId!, title: "Cash flow", html: markup!, source: { kind: "paste" }, place: base ? { type: "iterate", baseId: base } : { type: "separate" } });
    },
    [fixtureIds.diagnostics, revisionId, html, baseId] as const,
  );
  /** Every place that something had in any frame, so a shift that is undone counts as well. */
  const placesWhile = async (act: () => Promise<void>) => {
    await octave.page.evaluate(`{
      const seen = globalThis.seen = new Set();
      const look = () => {
        seen.add(JSON.stringify([".preview", ".versions", ".versions .viewports"].map((part) => document.querySelector(".studio " + part)?.getBoundingClientRect())));
        if (globalThis.seen === seen) requestAnimationFrame(look);
      };
      look();
    }`);
    await act();
    return octave.page.evaluate<string[]>("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => { const all = [...globalThis.seen]; globalThis.seen = undefined; resolve(all); })))");
  };
  const staysInPlace = async () => {
    const places = await placesWhile(async () => {
      await inStudio(octave, "Comment").click();
      await expect(surface(octave)).toBeFocused();
      await keyboard.press("Escape");
      await expect(surface(octave)).toHaveCount(0);
    });
    expect(places).toHaveLength(1);
  };
  const tipFits = async () => {
    await inStudio(octave, "Comment").hover();
    await expect(tip).toBeVisible();
    const [inner, outer, button] = [(await tip.boundingBox())!, (await studio(octave).boundingBox())!, (await inStudio(octave, "Comment").boundingBox())!];
    expect(inner.x).toBeGreaterThanOrEqual(outer.x + 11);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width - 11);
    expectNear(inner.y, button.y + button.height + 5);
  };
  const narrowTo = async (width: number) => {
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    await mouse.move(x, box.y + 200);
    await mouse.down();
    await mouse.move(x + (await paneWidth()) - width, box.y + 200, { steps: 4 });
    await mouse.up();
    await expect.poll(async () => Math.abs((await paneWidth()) - width)).toBeLessThanOrEqual(1);
  };

  const clean = page.replace(/<script.*<\/script>/, "");
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1440, 900));
  await octave.row("Octave", "Agent diagnostics").click();
  await add("first", clean);
  await add("clean", clean, "first");
  await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await expect(preview(octave, "A2").locator("h1")).toBeVisible();
  await paneSettled(octave.page);

  await test.step("the pointer and the keyboard both show the instructions", async () => {
    await expect(tip).toBeHidden();
    await tipFits();
    await expect(tip).toHaveText("Click an element. Click again to deselect. Drag to draw freehand. ↑ ↓ Select parent or child. Esc Cancel or exit.");
    await expect(inStudio(octave, "Comment")).toHaveAccessibleDescription(/Click an element.*parent or child.*Esc Cancel or exit/);
    await inStudio(octave, "Comment").click();
    await expect(tip).toBeVisible();
    await octave.screenshot("89-tip-commenting");
    await surface(octave).hover();
    await expect(tip).toBeHidden();
    await octave.screenshot("89-commenting");
    await keyboard.press("Escape");
    await inStudio(octave, "Phone").focus();
    await keyboard.press("Tab");
    await expect(inStudio(octave, "Comment")).toBeFocused();
    await expect(tip).toBeVisible();
    await octave.screenshot("89-tip-focus");
  });

  for (const width of [620, 540, 440, 340]) {
    await test.step(`nothing moves at ${width} px, and no row appears`, async () => {
      await narrowTo(width);
      await staysInPlace();
      await expect(octave.page.locator(".studio-facts")).toHaveCount(0);
      await tipFits();
      await octave.screenshot(`89-tip-${width}`);
    });
  }

  await test.step("a notice and the way to the newest version stay where they are", async () => {
    await add("notice", page, "clean");
    await expect(preview(octave, "A3").locator("h1")).toBeVisible();
    await expect(studio(octave).getByText("Left out 1 script.")).toBeVisible();
    for (const width of [620, 440]) {
      await narrowTo(width);
      await staysInPlace();
    }
    await inStudio(octave, "A2").click();
    for (const width of [620, 440]) {
      await narrowTo(width);
      await staysInPlace();
    }
    await inStudio(octave, "Comment").click();
    await expect(surface(octave)).toBeFocused();
    await octave.screenshot("89-older");
    await inStudio(octave, "Go to A3, the newest").click();
    await expect(preview(octave, "A3").locator("h1")).toBeVisible();
    await expect(studio(octave).getByText("Left out 1 script.")).toBeVisible();
    await octave.screenshot("89-notice");
  });
});

test("words that could not be saved wait in the note, also in another discussion, and can be sent after returning", async ({ lab }) => {
  const { octave } = await openFile(lab, "failed");
  const { mouse, keyboard } = octave.page;
  await inStudio(octave, "Comment").click();
  await comment(octave, "[data-label] b", "Show cents");
  const fail = await delayNextComment(octave, "design-comment.save");
  await hover(octave, "h1");
  await mouse.down();
  await mouse.up();
  await expect(field(octave)).toBeFocused();
  await keyboard.type("Say which month");
  // The pane goes away with the discussion, and the save is still on its way.
  await octave.row("OES", "Passenger types").click();
  await fail();
  await expect(card(octave)).toHaveCount(0);
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(field(octave)).toHaveValue("Say which month");
  await expect(card(octave).getByRole("alert")).toHaveText("Not saved. Try again.");
  await octave.screenshot("87-not-saved");
  await inStudio(octave, /^Send comment/).click();
  await expect(card(octave)).toHaveCount(0);
  await expect(chips(octave)).toHaveCount(1);
});

test("a failed submission can be retried without retyping", async ({ lab }) => {
  const { octave } = await openFile(lab, "retry");
  await inStudio(octave, "Comment").click();
  const { x, y } = await spot(octave, "h1");
  await octave.page.mouse.click(x, y);
  await field(octave).fill("Say which month");
  const reject = await delayNextComment(octave, "message.submit");
  await inStudio(octave, /^Send comment/).click();
  await expect(chips(octave)).toHaveCount(1);
  await reject();
  await expect(card(octave).getByRole("alert")).toHaveText("Not sent. Try again.");
  await expect(field(octave)).toHaveValue("Say which month");
  await octave.screenshot("88-retry");
  await inStudio(octave, /^Send comment/).click();
  await expect(card(octave)).toHaveCount(0);
  await expect(chips(octave)).toHaveCount(0);
  expect((await workspace(octave)).entries.filter(({ role, text }) => role === "user" && text.includes("Say which month"))).toHaveLength(1);
});

const tab = (octave: Instance, name: string | RegExp) => octave.page.getByRole("navigation", { name: "Brainstorm threads" }).getByRole("button", { name });
const sendTo = (octave: Instance) => select(studio(octave), "Send to");

async function openThread(octave: Instance, id: string, title: string) {
  await octave.page.evaluate(async ([mainId, projectId, id, title]) => {
    await (globalThis as unknown as Window).octave.createDiscussion(id!, projectId!, title!, { mainId: mainId!, question: `${title}?` });
  }, [fixtureIds.diagnostics, fixtureIds.octave, id, title]);
  await expect(tab(octave, title)).toBeVisible();
}

/** Opens the note on an element with the pointer. */
async function point(octave: Instance, selector: string, from?: { x: number; y: number }) {
  const { x, y } = await spot(octave, selector, from);
  await octave.page.mouse.click(x, y);
  await expect(field(octave)).toBeFocused();
}

test("a comment goes to the thread that is chosen for it, and the conversation on screen stays", async ({ lab }) => {
  const { octave } = await openFile(lab, "threads");
  const { keyboard } = octave.page;
  const main = fixtureIds.diagnostics;
  const requests = async (discussionId: string) => (await workspace(octave)).entries.filter((entry) => entry.discussionId === discussionId && entry.role === "user").map(({ text }) => text);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1440, 900));
  await paneSettled(octave.page);

  await test.step("with Main alone there is nothing to choose, and the comment goes to Main", async () => {
    await inStudio(octave, "Comment").click();
    await point(octave, "h1");
    await expect(card(octave)).not.toContainText("Send to");
    await expect(sendTo(octave)).toHaveCount(0);
    await field(octave).fill("Say which month");
    await octave.screenshot("90-main-only");
    await keyboard.press("ControlOrMeta+Enter");
    await expect(card(octave)).toHaveCount(0);
    await expect.poll(async () => (await requests(main)).length).toBe(2);
    expect((await requests(main))[1]).toContain("Say which month");
  });

  await openThread(octave, "copy", "Checkout copy");
  await openThread(octave, "pricing", "Pricing");

  await test.step("while Main works, a comment for a side thread leaves it alone", async () => {
    const before = (await workspace(octave)).runs.find(({ discussionId, status }) => discussionId === main && status === "streaming")!;
    expect(before).toBeDefined();
    await point(octave, "[data-label] b");
    await expect(sendTo(octave)).toHaveText("Main");
    await field(octave).fill("Show cents");
    await octave.screenshot("91-main");
    await sendTo(octave).click();
    await octave.screenshot("92-choices");
    await expect(octave.page.getByRole("listbox", { name: "Send to" }).getByRole("option")).toHaveText(["Main", "Checkout copy", "Pricing"]);
    // Escape closes the list, and the words stay.
    await keyboard.press("Escape");
    await expect(octave.page.getByRole("listbox", { name: "Send to" })).toBeHidden();
    await expect(field(octave)).toHaveValue("Show cents");
    await choose(studio(octave), "Send to", "Pricing");
    await expect(sendTo(octave)).toHaveText("Pricing");
    await expect(tab(octave, "Main")).toHaveAttribute("aria-pressed", "true");
    // The focus is still on the choice.
    await keyboard.press("ControlOrMeta+Enter");
    await expect(card(octave)).toHaveCount(0);
    await expect.poll(() => requests("pricing")).toHaveLength(1);
    const [text] = await requests("pricing");
    expect(text).toContain("Mockup A1 “Cash flow” (./studio/cash/v1/index.html), element “");
    expect(text).toContain("› Balance card › $48,250”");
    expect(text).toMatch(/Show cents$/);
    expect(await requests(main)).toHaveLength(2);
    const { runs, steers, designComments } = await workspace(octave);
    expect(runs.find(({ id }) => id === before.id)).toEqual(before);
    expect(runs.filter(({ discussionId }) => discussionId === main)).toHaveLength(2);
    expect(steers).toEqual([]);
    expect(designComments).toEqual([]);
    await expect(tab(octave, "Main")).toHaveAttribute("aria-pressed", "true");
    await expect(octave.page.locator(".bubble").filter({ hasText: "Show cents" })).toHaveCount(0);
    await octave.screenshot("93-sent-aside");
    // The working thread gets the next one in the same run.
    await point(octave, "#export", { x: 5, y: 5 });
    await expect(sendTo(octave)).toHaveText("Main");
    await choose(studio(octave), "Send to", "Pricing");
    await field(octave).fill("Say what it exports");
    await keyboard.press("ControlOrMeta+Enter");
    await expect(card(octave)).toHaveCount(0);
    const after = await workspace(octave);
    expect(after.runs.filter(({ discussionId }) => discussionId === "pricing")).toHaveLength(1);
    expect(after.steers.map(({ discussionId }) => discussionId)).toEqual(["pricing"]);
  });

  await test.step("a note keeps its thread while the person looks into others, and a new one starts with the thread on screen", async () => {
    await point(octave, "[data-label] em");
    await field(octave).fill("Say since when");
    await choose(studio(octave), "Send to", "Pricing");
    await tab(octave, "Checkout copy").click();
    await expect(tab(octave, "Checkout copy")).toHaveAttribute("aria-pressed", "true");
    await expect(field(octave)).toHaveValue("Say since when");
    await expect(sendTo(octave)).toHaveText("Pricing");
    await octave.screenshot("94-kept");
    // A second target keeps the words and chosen thread until the note closes.
    await hover(octave, "h1");
    await octave.page.mouse.down();
    await octave.page.mouse.up();
    await expect(card(octave)).toContainText("2 targets");
    await expect(sendTo(octave)).toHaveText("Pricing");
    await card(octave).getByText("Undo").click();
    await inStudio(octave, "Close comment").click();
    await expect(card(octave)).toHaveCount(0);
    await point(octave, "h1");
    await expect(card(octave)).toHaveAccessibleName("Comment on Cash flow");
    await expect(sendTo(octave)).toHaveText("Checkout copy");
    await expect(tab(octave, "Pricing, 1 queued")).toBeVisible();
    await expect(chips(octave)).toHaveCount(0);
    await field(octave).fill("A shorter title");
    await keyboard.press("ControlOrMeta+Enter");
    await expect(octave.page.locator(".bubble")).toHaveCount(1);
    expect((await requests("copy"))[0]).toMatch(/A shorter title$/);
    await pins(octave).first().click();
    await expect(field(octave)).toHaveValue("Say since when");
    await expect(sendTo(octave)).toHaveText("Pricing");
  });

  await test.step("only the thread can change, and its chip leads back to the element", async () => {
    await choose(studio(octave), "Send to", "Main");
    await inStudio(octave, "Close comment").click();
    await expect(tab(octave, "Main, 1 queued")).toBeVisible();
    await expect(tab(octave, "Pricing")).toHaveAccessibleName("Pricing");
    await pins(octave).first().click();
    await choose(studio(octave), "Send to", "Checkout copy");
    await inStudio(octave, "Close comment").click();
    await expect(chips(octave)).toHaveText([/Say since when/]);
    await chips(octave).getByRole("button", { name: /^Open comment/ }).click();
    await expect(sendTo(octave)).toHaveText("Checkout copy");
    await inStudio(octave, "Delete").click();
    await expect(chips(octave)).toHaveCount(0);
    await expect(card(octave)).toHaveCount(0);
  });
});

test("a comment for a thread that finishes meanwhile goes on in Main", async ({ lab }) => {
  const { octave } = await openFile(lab, "finished");
  await openThread(octave, "pricing", "Pricing");
  await inStudio(octave, "Comment").click();
  await point(octave, "h1");
  await choose(studio(octave), "Send to", "Pricing");
  await field(octave).fill("Say which month");
  await inStudio(octave, "Close comment").click();
  await expect(tab(octave, "Pricing, 1 queued")).toBeVisible();
  await point(octave, "[data-label] b");
  await choose(studio(octave), "Send to", "Pricing");
  await field(octave).fill("Show cents");
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.closeDiscussion("pricing"));
  await expect(sendTo(octave)).toHaveCount(0);
  await expect(chips(octave)).toHaveText([/Say which month/]);
  await expect(field(octave)).toHaveValue("Show cents");
  await inStudio(octave, "Close comment").click();
  await expect(chips(octave)).toHaveCount(2);
  expect((await workspace(octave)).designComments.map(({ discussionId }) => discussionId)).toEqual([fixtureIds.diagnostics, fixtureIds.diagnostics]);
});

test("one comment can select several elements or draw, and Escape discards even a captured drag", async ({ lab }) => {
  const { octave } = await openFile(lab, "gestures");
  const { mouse, keyboard } = octave.page;
  await paneSettled(octave.page);
  await inStudio(octave, "Comment").click();
  const first = await spot(octave, "[data-label] b");
  const second = await spot(octave, ".income-card b");
  const targets = card(octave).locator(".comment-targets button");
  const strokes = studio(octave).locator(".comment-ink polyline");
  await mouse.click(first.x, first.y);
  await field(octave).fill("Check this gap");
  await mouse.click(second.x, second.y);
  await expect(targets).toHaveCount(2);
  await expect(studio(octave).locator(".comment-box[data-open]")).toHaveCount(2);
  await octave.screenshot("precision-elements");
  await targets.first().click();
  await expect(targets).toHaveCount(1);
  await expect(field(octave)).toHaveValue("Check this gap");
  await card(octave).getByText("Undo").click();
  await expect(targets).toHaveCount(2);
  const drag = async () => {
    const x = (await spot(octave, ".cards")).x;
    await mouse.move(x - 25, first.y);
    await mouse.down();
    await expect(surface(octave)).toHaveCSS("cursor", "default");
    await mouse.move(x, first.y - 20, { steps: 4 });
    await mouse.move(x + 25, first.y, { steps: 4 });
    await expect(surface(octave)).toHaveCSS("cursor", "crosshair");
  };
  await drag();
  await mouse.up();
  await expect(surface(octave)).toHaveCSS("cursor", "default");
  await expect(targets).toHaveText(["Drawing"]);
  await expect(field(octave)).toHaveValue("Check this gap");
  await octave.screenshot("precision-drawing");
  await mouse.click(first.x, first.y);
  await expect(strokes).toHaveCount(0);
  await expect(targets).toHaveText(["$48,250"]);
  await card(octave).getByText("Undo").click();
  await expect(strokes).toHaveCount(1);
  await drag();
  await keyboard.press("Escape");
  await mouse.up();
  await expect(strokes).toHaveCount(0);
  await expect(card(octave)).toHaveCount(0);
  await expect(surface(octave)).toHaveCSS("cursor", "default");
  await keyboard.press("Escape");
  await expect(surface(octave)).toHaveCount(0);
  await expect(openPane(octave.page)).toHaveCount(1);
  await inStudio(octave, "Comment").click();
  await test.step("a drag goes before a selection of sessions", async () => {
    await octave.row("OES", "Passenger types").click({ modifiers: ["ControlOrMeta"] });
    const selected = octave.page.locator('.sidebar [aria-pressed="true"]');
    await expect(selected).not.toHaveCount(0);
    await drag();
    await keyboard.press("Escape");
    await expect(strokes).toHaveCount(0);
    await mouse.up();
    await expect(card(octave)).toHaveCount(0);
    await expect(selected).not.toHaveCount(0);
    await keyboard.press("Escape");
    await expect(selected).toHaveCount(0);
    await expect(surface(octave)).toBeVisible();
  });
  await drag();
  await mouse.up();
  await expect(field(octave)).toHaveValue("");
  await field(octave).fill("More space");
  await inStudio(octave, "Close comment").click();
  await pins(octave).first().click();
  await expect(strokes).toHaveCount(1);
  const before = (await strokes.boundingBox())!;
  await hover(octave, "h1");
  await mouse.wheel(0, 40);
  await expect.poll(async () => Math.abs(before.y - (await strokes.boundingBox())!.y - 40)).toBeLessThanOrEqual(1);
  await inStudio(octave, /^Send comment/).click();
  await expect(octave.page.locator(".bubble")).toHaveCount(2);
  const text = (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;
  expect(text).toContain("<polyline points=");
  expect(text).toContain("More space");
});

test("a freehand loop describes the visible amount, but a loop in a gap and an underline stay unlabelled", async ({ lab }) => {
  const { octave } = await openFile(lab, "circled");
  await paneSettled(octave.page);
  await inStudio(octave, "Comment").click();
  const amount = (await preview(octave, "A1").locator("[data-label] b").boundingBox())!;
  const gap = await spot(octave, ".cards");
  await circlePreview(octave.page, amount);
  await field(octave).fill("Check this amount");
  await expect(card(octave).locator(".comment-targets button")).toHaveText(["Drawing"]);
  await octave.screenshot("precision-circle");
  await circlePreview(octave.page, { x: gap.x - 7, y: gap.y - 7, width: 14, height: 14 });
  const { mouse } = octave.page;
  await mouse.move(amount.x, amount.y + amount.height);
  await mouse.down();
  await mouse.move(amount.x + amount.width, amount.y + amount.height, { steps: 6 });
  await mouse.up();
  await inStudio(octave, "Close comment").click();
  await expect(pins(octave)).toHaveCount(1);
  const target = (await workspace(octave)).designComments[0]!.target;
  if (!("drawings" in target)) throw new Error("Expected only drawings");
  expect(target.drawings.map(mark => mark.circled?.map(part => part.selector))).toEqual([
    ["body > main > div:nth-of-type(1) > div:nth-of-type(1) > b"], undefined, undefined,
  ]);
  await pins(octave).first().click();
  await inStudio(octave, /^Send comment/).click();
  await expect(octave.page.locator(".bubble")).toHaveCount(2);
  const request = (await workspace(octave)).entries.findLast(entry => entry.role === "user")!.text;
  expect(request.match(/Likely circled:/g)).toHaveLength(1);
  expect(request).toContain("Balance card › $48,250");
  expect(request).toContain("<b>$48,250</b>");
  expect(request.match(/<polyline points=/g)).toHaveLength(3);
});
