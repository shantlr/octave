import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { expect, test, type Instance } from "../support/lab.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";
import { approvedButton, approvedState, branch as branchCard, cards, openCard } from "../support/studio.ts";

type Window = { octave: OctaveBridge };
/** The parts of a page that these tests read. The types of a browser are not part of this project. */
type Field = { selectionStart: number; selectionEnd: number; setSelectionRange(start: number, end: number): void };
type Fade = { transitionProperty: string; currentTime: number; effect: { getTiming(): { duration: number } }; pause(): void; finish(): void };
type Picture = { naturalWidth: number };

/** Words, files and the end. */
const designSteps = 3;
/** Words, a page in two parts and the end. */
const htmlSteps = 4;
/** Any other answer. */
const answerSteps = 4;

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const toggle = (octave: Instance) => octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true });
const preview = (octave: Instance, label: string) => octave.page.frameLocator(`iframe[title="Preview of ${label}"]`);
/** Chromium sends the pointer to the page around a new frame until it knows where the frame is, even when the frame is ready. */
async function clickInFrame(target: Locator) {
  await target.evaluate((element) => element.addEventListener("pointermove", () => element.setAttribute("data-reached", ""), { once: true }));
  let x = 4;
  await expect.poll(async () => {
    // Only a pointer that moves is reported.
    await target.hover({ position: { x: (x = 12 - x), y: 6 } });
    return target.getAttribute("data-reached");
  }).toBe("");
  await target.click();
}
const approvals = (octave: Instance) => octave.page.getByRole("list", { name: "Approved designs" }).getByRole("listitem");
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
const width = (octave: Instance, selector: string) => octave.page.locator(selector).evaluate((element) => element.getBoundingClientRect().width);
const page = (title: string, body = "", head = "") => `<!doctype html><html><head><title>${title}</title>${head}</head><body><h1>${title}</h1>${body}</body></html>`;

/** A frame draws a moment after its card, so a picture taken at once would show it empty. */
async function pictureOfCanvas(octave: Instance, name: string) {
  // Only cards in sight have a picture.
  await inStudio(octave, "Fit all").click();
  for (const card of await cards(octave).all()) await expect(card.frameLocator("iframe").getByRole("heading", { includeHidden: true })).toBeVisible();
  await octave.page.waitForTimeout(150);
  await octave.screenshot(name);
}

async function openDiagnostics(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.page.getByRole("heading", { name: "Agent diagnostics", level: 1 })).toBeVisible();
}

async function send(octave: Instance, steps: number) {
  const count = await octave.page.locator(".bubble").count();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(count + 1);
  await octave.finishLatest(steps);
  await expect(octave.message).toHaveValue("");
}

async function paste(octave: Instance, html: string, place?: string | RegExp) {
  await studio(octave).getByRole("textbox", { name: "HTML" }).fill(html);
  if (place) await studio(octave).getByRole("radio", { name: place }).check();
  await studio(octave).getByRole("textbox", { name: "HTML" }).press("ControlOrMeta+Enter");
}

const versions = (octave: Instance) => studio(octave).getByRole("navigation", { name: "Design versions" }).getByRole("button");
const activeVersion = (octave: Instance) => studio(octave).getByRole("navigation", { name: "Design versions" }).locator('[aria-current="true"]');

/** The preview itself has no way to paste, so this goes through the canvas. */
async function startPaste(octave: Instance) {
  await inStudio(octave, "Canvas").click();
  await inStudio(octave, "Add a design").click();
  await inStudio(octave, "Paste HTML…").click();
}

/** The canvas opens once there are several directions. Its last card is the newest one here. */
async function chooseLatest(octave: Instance) {
  if (await inStudio(octave, "Canvas").count()) await inStudio(octave, "Canvas").click();
  await cards(octave).last().getByRole("button", { name: /^Open/ }).click();
  await octave.page.getByRole("dialog").getByRole("button", { name: "Full preview ↗" }).click();
}

/** What the agent got last. */
const lastRequest = async (octave: Instance) => (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;

async function exportTo(octave: Instance, path: string) {
  await octave.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = ((...args: unknown[]) => {
      (globalThis as unknown as { asked: unknown }).asked = args.at(-1);
      return Promise.resolve({ canceled: false, filePath });
    }) as typeof dialog.showSaveDialog;
  }, path);
  await inStudio(octave, "More actions").click();
  await inStudio(octave, "Export").click();
  await expect(studio(octave).locator(".studio-notice")).toContainText("Exported");
  const asked = await octave.app.evaluate(() => (globalThis as unknown as { asked: { defaultPath: string } }).asked);
  return { name: asked.defaultPath, html: readFileSync(path, "utf8") };
}

test("a discussion goes from a request to directions, a branch, an approval and an export, and all of it survives a restart", async ({ lab }) => {
  const octave = await lab.open("studio");
  const { page: window } = octave;
  await openDiagnostics(octave);
  const draft = "Keep the last few events before a disconnect,";

  await test.step("a request joins the draft, and nothing is sent by itself", async () => {
    await expect(octave.message).toHaveValue(`${draft} `);
    await toggle(octave).click();
    await expect(studio(octave)).toContainText("No repository is needed");
    await octave.screenshot("60-start");
    await inStudio(octave, "Ask for three directions").click();
    await expect(octave.message).toHaveValue(new RegExp(`^${draft}\n\nCreate three clearly different directions`));
    await expect(octave.message).toBeFocused();
    expect(await octave.message.evaluate((field) => (field as unknown as Field).selectionStart)).toBe(draft.length);
    await expect(window.locator(".bubble")).toHaveCount(0);
  });

  await test.step("the files of the agent appear side by side by themselves", async () => {
    await send(octave, designSteps);
    await expect(window.locator(".reply-designs button")).toHaveText([/Created · A1/, /Created · B1/, /Created · C1/]);
    await expect(cards(octave)).toHaveText([/A1.*Calm list/, /B1.*Bold cards/, /C1.*Dense table/]);
    await expect(studio(octave).frameLocator("iframe").nth(1).locator("h1")).toHaveText("Bold cards");
    // Each picture shows the whole width of its page, and stays inside its card.
    for (const card of await cards(octave).all()) {
      const [outer, inner] = [(await card.boundingBox())!, (await card.locator("iframe").boundingBox())!];
      expect(inner.x).toBeGreaterThanOrEqual(outer.x);
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
    }
    await pictureOfCanvas(octave, "62-directions");
  });

  await test.step("a change becomes the next revision of the same direction", async () => {
    await openCard(octave, "A1");
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Calm list");
    await expect(versions(octave)).toHaveText(["A1", "B1", "C1"]);
    for (const name of ["Ask for changes", "Branch"]) await expect(inStudio(octave, name)).toHaveCount(0);
    // Only the versions are below the preview.
    const [pane, area] = [(await studio(octave).boundingBox())!, (await studio(octave).locator(".preview").boundingBox())!];
    expect(pane.y + pane.height - area.y - area.height).toBeLessThanOrEqual(54);
    await expect(octave.message).toHaveValue("");
    await octave.screenshot("62b-selected");
    await octave.message.fill("Change the mockup to warmer colors");
    await send(octave, designSteps);
    // The agent can read the file, so its path is enough.
    expect(await lastRequest(octave)).toBe("Selected in the Studio: mockup A1 “Calm list” (./studio/calm-list/v1/index.html)\n\n---\n\nChange the mockup to warmer colors");
    await expect(window.locator(".bubble").last()).toHaveText(/^A1 Calm list\s*Change the mockup to warmer colors$/);
    await expect(window.locator(".reply-designs button").last()).toContainText("Created · A2");
    await inStudio(octave, "Go to A2, the newest").click();
    await expect(preview(octave, "A2").getByRole("heading")).toHaveText("Calm list, warmer");
    await octave.screenshot("63-revision");
    await inStudio(octave, "Canvas").click();
    await expect(cards(octave)).toHaveText([/A2.*Calm list, warmer/, /B1/, /C1/]);
  });

  await test.step("an older revision can be approved and branched, and stays as it was", async () => {
    await openCard(octave, "A2");
    await inStudio(octave, "A1").click();
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Calm list");
    await inStudio(octave, "Approve A1").click();
    await expect(approvals(octave)).toHaveText([/You approved A1 · Calm list/]);
    await expect(approvedState(octave)).toHaveText(/ is approved$/);
    await octave.screenshot("63b-approved");
    await inStudio(octave, "Canvas").click();
    await branchCard(octave, "A1");
    await openCard(octave, "D1");
    await expect(studio(octave)).toContainText("Made from A1.");
    await expect(preview(octave, "D1").getByRole("heading")).toHaveText("Calm list");
    await startPaste(octave);
    await paste(octave, page("Branch goes on"));
    await expect(preview(octave, "D2").getByRole("heading")).toHaveText("Branch goes on");
    await inStudio(octave, "Canvas").click();
    await expect(cards(octave)).toHaveText([/A1.*Approved/, /D2.*Branch goes on/, /D1/, /A2/, /A1.*In flow/, /B1/, /C1/]);
    await pictureOfCanvas(octave, "64-branch");
  });

  await test.step("the line in the discussion leads back to the approved revision after further edits", async () => {
    await button(octave, "Show A1, approved").click();
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Calm list");
    await expect(inStudio(octave, "Go to A2, the newest")).toBeVisible();
    await octave.screenshot("65-approved");
    const { name, html } = await exportTo(octave, join(lab.root, "export.html"));
    expect(name).toBe("Calm-list-A1.html");
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain("<title>Calm list</title>");
    expect(html).not.toContain("about:srcdoc");
  });

  const before = await workspace(octave);
  const approvedId = before.designs.approvals[0]!.revisionId;
  await octave.message.fill("Not sent yet");
  await octave.quit();

  const again = await lab.open("studio");
  await openDiagnostics(again);
  await expect(again.message).toHaveValue("Not sent yet");
  expect((await workspace(again)).designs).toEqual(before.designs);
  await button(again, "Show A1, approved").click();
  await expect(preview(again, "A1").getByRole("heading")).toHaveText("Calm list");
  // What a handoff will read later.
  const read = await again.page.evaluate((id) => (globalThis as unknown as Window).octave.designs.get(id), approvedId);
  expect(read).toMatchObject({ status: "loaded", design: { id: approvedId, label: "A1", isApproved: true, html: expect.stringContaining("<title>Calm list</title>") as unknown } });
  // A newer approval takes over, and the older line stays.
  await inStudio(again, "A2").click();
  await inStudio(again, "Approve A2").click();
  await expect(approvals(again)).toHaveText([/You approved A1.*Replaced by a later approval/, /You approved A2 · Calm list, warmer/]);
  await again.quit();
});

test("two discussions keep their own designs, panes and drafts, also beside a linked idea", async ({ lab }) => {
  const octave = await lab.open("panes");
  const { page: window } = octave;
  await openDiagnostics(octave);
  await octave.page.evaluate(
    ([discussionId, projectId]) => (globalThis as unknown as Window).octave.ideas.save("idea-1", projectId!, "Show the last events", { discussionId: discussionId!, entryId: null, quote: "", start: null }),
    [fixtureIds.diagnostics, fixtureIds.octave],
  );
  const linked = window.getByRole("complementary", { name: "Linked ideas" });
  const ideaToggle = button(octave, "Linked idea");
  await octave.message.fill("Half a\nthought");
  // Typing goes on in the same field, so its selection has to survive as well.
  await octave.message.evaluate((field) => (field as unknown as Field).setSelectionRange(2, 4));

  await test.step("one pane at a time, and the draft does not notice", async () => {
    await ideaToggle.click();
    await expect(linked).toBeVisible();
    await toggle(octave).click();
    await expect(linked).toHaveCount(0);
    await expect(ideaToggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(octave)).toHaveAttribute("aria-pressed", "true");
    await inStudio(octave, "Paste HTML").click();
    await studio(octave).getByRole("textbox", { name: "HTML" }).fill("<h1>Unfinished");
    await ideaToggle.click();
    await expect(studio(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("Half a\nthought");
    expect(await octave.message.evaluate((field) => [(field as unknown as Field).selectionStart, (field as unknown as Field).selectionEnd])).toEqual([2, 4]);
  });

  await test.step("pasted text waits as well, and becomes the first design without an agent", async () => {
    await toggle(octave).click();
    await expect(studio(octave).getByRole("textbox", { name: "HTML" })).toHaveValue("<h1>Unfinished");
    await studio(octave).getByRole("textbox", { name: "HTML" }).fill("Just words");
    await expect(studio(octave).getByRole("status")).toHaveText("There are no HTML tags in this text.");
    await expect(inStudio(octave, "Open preview")).toBeDisabled();
    await studio(octave).getByRole("textbox", { name: "HTML" }).press("ControlOrMeta+Enter");
    await expect(studio(octave).getByRole("textbox", { name: "HTML" })).toHaveValue("Just words");
    await octave.screenshot("studio-paste-shortcut");
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
    await paste(octave, page("Diagnostics one"));
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Diagnostics one");
    await expect(octave.message).toHaveValue("Half a\nthought");
  });

  await test.step("another discussion starts with nothing, and keeps its own", async () => {
    await octave.row("OES", "Passenger types").click();
    await expect(studio(octave)).toHaveCount(0);
    await octave.message.fill("Something else");
    await toggle(octave).click();
    await inStudio(octave, "Paste HTML").click();
    await paste(octave, page("Checkout one"));
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Checkout one");
    await inStudio(octave, "Approve A1").click();
    // The approval stands behind the request that still waits, and does not answer it.
    await expect(approvals(octave)).toHaveText([/You approved A1 · Checkout one/]);
    await expect(octave.message).toHaveValue("Something else");
  });

  await test.step("the way back finds the pane, its revision and the draft", async () => {
    await octave.row("Octave", "Agent diagnostics").click();
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Diagnostics one");
    await expect(approvals(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("Half a\nthought");
    await startPaste(octave);
    await paste(octave, page("Another way"), "New direction from A1");
    await inStudio(octave, "Canvas").click();
    await expect(cards(octave)).toHaveText([/A1.*Diagnostics one/]);
    await inStudio(octave, "Show history").click();
    await expect(studio(octave)).toContainText("Alternative from A1");
    await expect(cards(octave)).toHaveText([/A1.*Diagnostics one/, /B1.*Another way/, /A1.*In flow/]);
    await ideaToggle.click();
    await expect(linked).toBeVisible();
    await toggle(octave).click();
    await expect(cards(octave)).toHaveCount(3);
    await pictureOfCanvas(octave, "69-beside-linked-idea");
    await expect(octave.message).toHaveValue("Half a\nthought");
  });
  await octave.quit();

  const again = await lab.open("panes");
  await openDiagnostics(again);
  await expect(again.message).toHaveValue("Half a\nthought");
  await toggle(again).click();
  await expect(cards(again)).toHaveCount(1);
  await again.row("OES", "Passenger types").click();
  await expect(again.message).toHaveValue("Something else");
  await expect(approvals(again)).toHaveCount(1);
  await again.quit();
});

test("nothing in a design runs, loads, leaves or reaches Octave", async ({ lab }) => {
  const requests: string[] = [];
  let connections = 0;
  const server: Server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.end("x");
  }).on("connection", () => (connections += 1));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const outside = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const secret = join(lab.root, "secret.svg");
  writeFileSync(secret, '<svg xmlns="http://www.w3.org/2000/svg" width="77" height="55"/>');
  const inline = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='31' height='17'/%3E";
  const hostile = page(
    "Hostile",
    `<img id="local" src="file://${secret}" alt="local"><img id="remote" src="${outside}/image" srcset="${outside}/set 2x" onerror="top.reached = 'handler'" alt="remote"><img id="inline" src="${inline}" alt="inline">
     <iframe src="${outside}/frame"></iframe><object data="${outside}/object"></object><video poster="${outside}/poster" src="${outside}/video"></video>
     <a id="out" href="${outside}/link">Leave</a> <a id="self" href="${outside}/self" target="_top">Take over</a> <a id="code" href="javascript:top.reached='link'">Run</a> <a id="part" href="#end">Go down</a>
     <form action="${outside}/form"><button id="send">Send</button></form>
     <p id="styled" style="background: url(${outside}/style)">x</p><p id="end" style="margin-top: 3000px">End</p>`,
    `<base href="${outside}/"><meta http-equiv="refresh" content="0;url=${outside}/refresh"><link rel="preconnect" href="${outside}"><link rel="stylesheet" href="${outside}/sheet"><style>@import url("${outside}/import;x"); @font-face { font-family: x; src: url(${outside}/font) } body { font-family: x } #styled { color: rgb(1, 2, 3) }</style>
     <script>top.reached = "script"; fetch("${outside}/fetch")</script><script src="${outside}/script"></script>`,
  );

  const octave = await lab.open("isolation");
  const { page: window } = octave;
  await openDiagnostics(octave);
  await toggle(octave).click();
  await inStudio(octave, "Paste HTML").click();
  await paste(octave, hostile);
  const shown = preview(octave, "A1");
  await expect(shown.getByRole("heading")).toHaveText("Hostile");

  await test.step("the page is there without anything from outside, and says what is missing", async () => {
    await expect(studio(octave)).toContainText(/Left out 3 scripts and \d+ outside files\./);
    await expect(shown.locator("#styled")).toHaveCSS("color", "rgb(1, 2, 3)");
    expect(await shown.locator("#inline").evaluate((image) => (image as unknown as Picture).naturalWidth)).toBe(31);
    for (const id of ["#local", "#remote"]) expect(await shown.locator(id).evaluate((image) => (image as unknown as Picture).naturalWidth)).toBe(0);
    await octave.screenshot("66-left-out");
  });

  await test.step("links and forms lead nowhere, and a link to a part of the page works", async () => {
    for (const id of ["#out", "#self", "#code", "#send"]) {
      await shown.locator(id).click();
      await expect(shown.getByRole("heading")).toHaveText("Hostile");
    }
    await shown.locator("#part").click();
    await expect(shown.locator("#end")).toBeInViewport();
    await expect(shown.getByRole("heading")).not.toBeInViewport();
  });

  await test.step("the frame has an origin of its own and no bridge", async () => {
    await expect(window.locator("iframe")).toHaveAttribute("sandbox", "");
    const frame = window.frames().find((candidate) => candidate !== window.mainFrame())!;
    // Read by the test driver. The page itself cannot run anything.
    expect(await frame.evaluate(() => [String((globalThis as unknown as { origin: unknown }).origin), typeof (globalThis as unknown as Partial<Window>).octave])).toEqual(["null", "undefined"]);
    expect(await window.evaluate("document.querySelector('iframe').contentDocument")).toBeNull();
    expect(await window.evaluate(() => (globalThis as unknown as { reached?: string }).reached)).toBeUndefined();
  });

  await test.step("the sandbox and the policy hold without the clean-up in front of them", async () => {
    await window.evaluate(`{
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "");
      frame.id = "raw";
      frame.srcdoc = ${JSON.stringify(hostile)};
      document.querySelector(".preview").append(frame);
    }`);
    const raw = window.frameLocator("#raw");
    await expect(raw.getByRole("heading")).toHaveText("Hostile");
    for (const id of ["#local", "#remote"]) expect(await raw.locator(id).evaluate((image) => (image as unknown as Picture).naturalWidth)).toBe(0);
    expect(await window.evaluate(() => (globalThis as unknown as { reached?: string }).reached)).toBeUndefined();
    await window.evaluate(`document.querySelector("#raw").remove()`);
  });

  await test.step("an exported page needs nothing either", async () => {
    const { html } = await exportTo(octave, join(lab.root, "hostile.html"));
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain(inline);
    expect(html).not.toMatch(/<script|<link|<iframe|<object|<base|onerror|http-equiv="refresh"|@import|javascript:|127\.0\.0\.1:\d+\/(?:image|set|video|poster|style|font)\b/);
  });

  // Long enough for a connection that would only open late.
  await window.waitForTimeout(500);
  expect({ connections, requests }).toEqual({ connections: 0, requests: [] });
  expect(octave.app.windows()).toHaveLength(1);
  await expect(octave.message).toHaveValue("Keep the last few events before a disconnect, ");
  await octave.quit();
  await new Promise((resolve) => server.close(resolve));
});

test("the smallest window has room for the chat and the preview", async ({ lab }) => {
  const octave = await lab.open("small");
  const { page: window } = octave;
  await openDiagnostics(octave);
  await toggle(octave).click();
  await inStudio(octave, "Paste HTML").click();
  await paste(octave, page("First", "<ul><li>Checkout redesign</li><li>Passenger types</li></ul>", "<style>body{margin:0;padding:48px;background:#f4f7ff;font:20px system-ui}li{margin:12px 0;padding:20px;border-radius:12px;background:#fff;list-style:none}ul{padding:0}</style>"));
  await expect(preview(octave, "A1").getByRole("heading")).toHaveText("First");

  await test.step("the divider moves with pointer and keyboard, and its place is kept", async () => {
    await resize(octave, 1340, 840);
    const divider = window.getByRole("separator", { name: "Resize Design Studio" });
    const from = await width(octave, ".studio");
    const box = (await divider.boundingBox())!;
    await window.mouse.move(box.x, 400);
    await window.mouse.down();
    // To the right is over the preview, which must not take the pointer.
    await window.mouse.move(box.x + 60, 400, { steps: 4 });
    await window.mouse.up();
    await expect.poll(() => width(octave, ".studio")).toBeCloseTo(from - 60, -1);
    await divider.press("ArrowLeft");
    const wider = await width(octave, ".studio");
    await expect.poll(async () => (await workspace(octave)).designs.paneWidth).toBe(wider);
    // The conversation keeps enough room, however far someone pulls.
    await window.mouse.move((await divider.boundingBox())!.x, 400);
    await window.mouse.down();
    await window.mouse.move(100, 400, { steps: 4 });
    await window.mouse.up();
    expect(await width(octave, ".conversation")).toBeGreaterThanOrEqual(320);
  });

  await test.step("at 840 × 480, the Studio lies over the conversation, and the list and the message stay", async () => {
    await resize(octave, 840, 480);
    const list = (await window.getByRole("navigation", { name: "Workspace" }).boundingBox())!;
    expect(list.x).toBe(0);
    const side = (await studio(octave).boundingBox())!;
    expect(side.x).toBeGreaterThan(list.width);
    expect(side.width).toBeGreaterThanOrEqual(400);
    expect(side.y + side.height).toBeLessThanOrEqual((await window.locator(".composer").boundingBox())!.y);
    expect(await window.evaluate("document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight")).toBe(true);
    for (const control of [octave.message, inStudio(octave, "Approve A1"), inStudio(octave, "Close Design Studio"), toggle(octave)]) await expect(control).toBeInViewport({ ratio: 1 });
    await expect(preview(octave, "A1").getByRole("heading")).toBeInViewport();
    await octave.message.fill("Still room to write");
    await inStudio(octave, "Preview width, Auto").click();
    await inStudio(octave, "Desktop").click();
    await octave.screenshot("67-small");
    // The longer word fits as well.
    await inStudio(octave, "Approve A1").click();
    for (const target of [approvedButton(octave, "A1"), inStudio(octave, "Close Design Studio")]) await expect(target).toBeInViewport({ ratio: 1 });
    await inStudio(octave, "More actions").click();
    await expect(inStudio(octave, "Export")).toBeInViewport({ ratio: 1 });
    await octave.screenshot("67b-menu");
    await window.keyboard.press("Escape");
    await inStudio(octave, "Canvas").click();
    await expect(cards(octave)).toHaveCount(1);
    await pictureOfCanvas(octave, "68-small-directions");
    await octave.row("OES", "Passenger types").click();
    await expect(window.getByRole("heading", { name: "Passenger types", level: 1 })).toBeVisible();
    await expect(studio(octave)).toHaveCount(0);
    await expect(window.getByRole("navigation", { name: "Workspace" })).toBeVisible();
  });
  await octave.quit();
});

test("tabs below the preview switch versions, and the width controls stay compact", async ({ lab }) => {
  const octave = await lab.open("versions");
  const { page: window } = octave;
  await resize(octave, 1500, 860);
  await openDiagnostics(octave);
  const add = (id: string, title: string, place: { type: "iterate" | "branch"; baseId: string } | { type: "separate" }) =>
    window.evaluate((design) => (globalThis as unknown as Window).octave.designs.add(design), { revisionId: id, discussionId: fixtureIds.diagnostics, title, html: page(title, '<p style="height:3000px">Long</p><p>End</p>'), source: { kind: "paste" as const }, place });
  const frame = studio(octave).locator(".preview iframe");
  const area = studio(octave).locator(".preview");
  const pageWidth = () => frame.evaluate((element) => (element as unknown as { offsetWidth: number }).offsetWidth);
  const areaWidth = () => area.evaluate((element) => (element as unknown as { clientWidth: number }).clientWidth);
  const divider = window.getByRole("separator", { name: "Resize Design Studio" });
  const drag = async (dx: number) => {
    const box = (await divider.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + 300];
    await window.mouse.move(x, y);
    await window.mouse.down();
    await window.mouse.move(x + dx, y, { steps: 4 });
    await window.mouse.up();
  };
  const paneWidth = () => width(octave, ".studio");

  await test.step("a single design has no tabs", async () => {
    await add("one", "Calm list", { type: "separate" });
    await toggle(octave).click();
    await paneSettled(window);
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Calm list");
    await expect(versions(octave)).toHaveCount(0);
  });

  await test.step("one click opens any revision or alternative", async () => {
    await add("two", "Calm list, warmer", { type: "iterate", baseId: "one" });
    await add("three", "Bold cards", { type: "separate" });
    await add("four", "Dense table", { type: "separate" });
    await openCard(octave, "B1");
    await expect(versions(octave)).toHaveText(["A1", "A2", "B1", "C1"]);
    for (const [label, title] of [["A2", "Calm list, warmer"], ["C1", "Dense table"], ["A1", "Calm list"], ["B1", "Bold cards"]] as const) {
      await inStudio(octave, label).click();
      await expect(preview(octave, label).getByRole("heading")).toHaveText(title);
      await expect(activeVersion(octave)).toHaveText(label);
      await expect(inStudio(octave, label)).toHaveAttribute("title", title);
    }
    await inStudio(octave, "Approve B1").click();
    await expect(inStudio(octave, "B1, approved")).toHaveAttribute("title", "Bold cards, approved");
    await octave.screenshot("80-version-tabs");
  });

  await test.step("the tabs are centered and stay while the page scrolls", async () => {
    const row = studio(octave).getByRole("navigation", { name: "Design versions" });
    const before = (await row.boundingBox())!;
    const pane = (await studio(octave).boundingBox())!;
    expect(Math.abs(before.x + before.width / 2 - pane.x - pane.width / 2)).toBeLessThanOrEqual(1);
    await area.hover();
    await expect(async () => {
      await window.mouse.wheel(0, 5000);
      await expect(preview(octave, "B1").getByText("End")).toBeInViewport({ timeout: 300 });
    }).toPass();
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await row.boundingBox()).toEqual(before);
    await octave.screenshot("81-scrolled");
  });

  await test.step("Auto follows the pane, and the others keep their width", async () => {
    await expect(inStudio(octave, "Auto")).toHaveAttribute("aria-pressed", "true");
    await expect(inStudio(octave, "Auto")).toHaveAttribute("title", /^Auto/);
    for (const name of [/\bPane\b/, /Paste HTML/]) await expect(studio(octave).getByRole("button", { name })).toHaveCount(0);
    const before = await pageWidth();
    expect(before).toBe(await areaWidth());
    await drag(-60);
    await expect.poll(pageWidth).toBeGreaterThan(before);
    expect(await pageWidth()).toBe(await areaWidth());
    await inStudio(octave, "Desktop").click();
    await expect.poll(pageWidth).toBe(1280);
    await inStudio(octave, "Phone").click();
    await expect.poll(pageWidth).toBe(393);
    await octave.screenshot("82-phone");
  });

  await test.step("a narrow pane has one menu with all widths", async () => {
    await drag(150);
    await expect.poll(paneWidth).toBeLessThan(570);
    await expect(studio(octave).getByRole("group", { name: "Preview width" })).toBeHidden();
    for (const [from, to, size] of [["Phone", "Desktop", 1280], ["Desktop", "Phone", 393], ["Phone", "Auto", undefined]] as const) {
      await inStudio(octave, `Preview width, ${from}`).click();
      const choices = studio(octave).locator(".width-menu .menu");
      await expect(choices.getByRole("button")).toHaveText([/Auto/, /Desktop/, /Phone/]);
      await expect(choices.locator('[aria-pressed="true"]')).toHaveText(new RegExp(from));
      if (to === "Auto") await octave.screenshot("83-width-menu");
      await choices.getByRole("button", { name: to }).click();
      await expect(choices).toBeHidden();
      await expect(inStudio(octave, `Preview width, ${to}`)).toBeVisible();
      await expect.poll(pageWidth).toBe(size ?? (await areaWidth()));
    }
    await inStudio(octave, "More actions").click();
    await expect(inStudio(octave, "Export")).toBeVisible();
    await expect(studio(octave).getByText("Paste HTML")).toHaveCount(0);
    await window.keyboard.press("Escape");
  });

  await test.step("with many versions, the active tab stays in sight in the narrowest pane", async () => {
    for (let number = 1; number <= 14; number += 1) await add(`more-${number}`, `More ${number}`, { type: "separate" });
    await drag(600);
    await expect.poll(paneWidth).toBe(280);
    const isSeen = (label: string) => async () => {
      const [row, tab, pane] = [(await studio(octave).locator(".versions .viewports").boundingBox())!, (await inStudio(octave, label).boundingBox())!, (await studio(octave).boundingBox())!];
      return row.x >= pane.x && row.x + row.width <= pane.x + pane.width && tab.x >= row.x && tab.x + tab.width <= row.x + row.width;
    };
    await inStudio(octave, "Canvas").click();
    await inStudio(octave, "Open Q1, More 14").press("Enter");
    await button(octave, "Full preview ↗").click();
    await expect(activeVersion(octave)).toHaveText("Q1");
    await expect.poll(isSeen("Q1")).toBe(true);
    const pane = (await studio(octave).boundingBox())!;
    for (const control of await studio(octave).locator("header > button, header > .width-menu > button").all()) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(pane.x);
      expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
    }
    // Two lines: the title with the way out, and everything else.
    const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
    await inStudio(octave, "Close Design Studio").focus();
    expect(Math.abs((await middle(inStudio(octave, "Close Design Studio"))) - (await middle(studio(octave).getByRole("heading", { name: "More 14" }))))).toBeLessThanOrEqual(2);
    for (const name of ["Comment", "Canvas", "More actions", "Approve Q1"]) expect(Math.abs((await middle(inStudio(octave, name))) - (await middle(inStudio(octave, "Preview width, Auto"))))).toBeLessThanOrEqual(2);
    await octave.screenshot("84-narrowest");
    await inStudio(octave, "Canvas").click();
    await inStudio(octave, "Show designs of A2").press("Enter");
    await inStudio(octave, "Open A1, Calm list").press("Enter");
    await button(octave, "Full preview ↗").click();
    await expect.poll(isSeen("A1")).toBe(true);
    expect(await window.evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('#root').scrollLeft === 0")).toBe(true);
  });
  await octave.quit();
});

test("the approved version has a check in the header and on its tab, and both follow each change", async ({ lab }) => {
  const octave = await lab.open("approved-state");
  const { page: window } = octave;
  await resize(octave, 1500, 860);
  await openDiagnostics(octave);
  await window.evaluate(async ([discussionId, html]) => {
    const { octave } = globalThis as unknown as Window;
    const add = (revisionId: string, title: string, place: { type: "iterate"; baseId: string } | { type: "separate" }) => octave.designs.add({ revisionId, discussionId: discussionId!, title, html: html!, source: { kind: "paste" }, place });
    await add("one", "Flat list", { type: "separate" });
    await add("two", "Flat list, warmer", { type: "iterate", baseId: "one" });
    await add("three", "Grouped list", { type: "separate" });
  }, [fixtureIds.diagnostics, page("List", "<p>Some words</p>")]);
  await toggle(octave).click();
  await openCard(octave, "A2");
  await paneSettled(window);
  const tabNames = () => versions(octave).evaluateAll((tabs) => tabs.map((tab) => { const it = tab as unknown as { ariaLabel: string | null; textContent: string; querySelector(selector: string): unknown }; return [it.ariaLabel ?? it.textContent, it.querySelector("svg") !== null]; }));
  const approve = (label: string) => inStudio(octave, `Approve ${label}`);

  /** The labels that the approved button shows once a fade is over. */
  const shownLabel = () => studio(octave).locator(".approved > span").evaluateAll((all) => all.filter((element) => element.ownerDocument.defaultView!.getComputedStyle(element).opacity === "1").map(({ textContent }) => textContent));

  await test.step("without an approval, there is an action and no check", async () => {
    await expect(approve("A2")).toHaveText("Approve");
    await expect(approvedState(octave)).toHaveText(/ is not approved$/);
    expect(await tabNames()).toEqual([["A1", false], ["A2", false], ["B1", false]]);
    await octave.screenshot("90-not-approved");
  });

  await test.step("an approval shows at once, as a state in full strength", async () => {
    await approve("A2").focus();
    await window.keyboard.press("Enter");
    await expect(approvedState(octave)).toHaveText(/ is approved$/);
    await expect(approve("A2")).toHaveCount(0);
    const state = approvedButton(octave, "A2");
    await expect(state.locator("svg")).toHaveCount(1);
    await expect(state).toHaveCSS("color", "rgb(89, 69, 182)");
    await expect(state).toHaveCSS("background-color", "rgb(232, 228, 253)");
    await expect(state).toHaveCSS("opacity", "1");
    await expect(state).toHaveAccessibleDescription("A2 is approved");
    await expect.poll(tabNames).toEqual([["A1", false], ["A2, approved", true], ["B1", false]]);
    // The keyboard is still on the button, so it says what the next press does.
    await expect(state).toBeFocused();
    await expect.poll(shownLabel).toEqual(["Remove approval"]);
    await octave.screenshot("91a-approved-focus");
    await window.keyboard.press("Tab");
    await expect(inStudio(octave, "Close Design Studio")).toBeFocused();
    await expect.poll(shownLabel).toEqual(["Approved"]);
    await octave.screenshot("91-approved");
  });

  await test.step("the pointer shows what a click does, and nothing in the header moves", async () => {
    const places = () => studio(octave).locator("header button:visible, header h2").evaluateAll((all) => all.map((element) => { const { x, width } = element.getBoundingClientRect(); return [x, width]; }));
    const before = await places();
    await approvedButton(octave, "A2").hover();
    await expect.poll(shownLabel).toEqual(["Remove approval"]);
    expect(await places()).toEqual(before);
    await octave.screenshot("91b-approved-hover");
    await inStudio(octave, "More actions").hover();
    await expect.poll(shownLabel).toEqual(["Approved"]);
    expect(await places()).toEqual(before);
  });

  await test.step("the labels fade both ways in 140 ms, and switch at once with reduced motion", async () => {
    /** Holds the fades halfway, so the test does not depend on timing. */
    const fades = () => approvedButton(octave, "A2").evaluate((element) => {
      const all = (element.getAnimations({ subtree: true }) as Fade[]).filter(({ transitionProperty }) => transitionProperty === "opacity");
      const durations = all.map((one) => { one.pause(); one.currentTime = 70; return one.effect.getTiming().duration; });
      const seen = [...element.children].map((child) => Number(element.ownerDocument.defaultView!.getComputedStyle(child).opacity));
      for (const one of all) one.finish();
      return { durations, isHalfway: seen.every((value) => value > 0.3 && value < 0.7) };
    });
    for (const target of [approvedButton(octave, "A2"), inStudio(octave, "More actions")]) {
      await target.hover();
      expect(await fades()).toEqual({ durations: [140, 140], isHalfway: true });
    }
    await window.emulateMedia({ reducedMotion: "reduce" });
    for (const [target, label] of [[approvedButton(octave, "A2"), "Remove approval"], [inStudio(octave, "More actions"), "Approved"]] as const) {
      await target.hover();
      expect((await fades()).durations).toEqual([]);
      expect(await shownLabel()).toEqual([label]);
    }
    await window.emulateMedia({ reducedMotion: null });
  });

  await test.step("the same button takes the approval back, and the preview stays open", async () => {
    for (const key of ["Enter", "Space"]) {
      await approvedButton(octave, "A2").focus();
      await window.keyboard.press(key);
      await expect(approve("A2")).toHaveText("Approve");
      await expect(approve("A2")).toBeFocused();
      await expect(approvedState(octave)).toHaveText("A2 is not approved");
      await expect.poll(tabNames).toEqual([["A1", false], ["A2", false], ["B1", false]]);
      await expect(preview(octave, "A2").getByRole("heading")).toHaveText("List");
      await window.keyboard.press(key);
      await expect(approvedState(octave)).toHaveText("A2 is approved");
    }
    // The second click of a double click is no answer to what the first one did.
    await approvedButton(octave, "A2").dblclick();
    await expect(approvedState(octave)).toHaveText("A2 is not approved");
    await expect(approve("A2")).toBeEnabled();
    await approve("A2").click();
    await expect(approvedState(octave)).toHaveText("A2 is approved");
  });

  await test.step("what could not be saved stays as it was and says so", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      const failing = new Set(["design.organize", "design.approve"]);
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", (event, input) => (failing.delete(input.type) ? Promise.reject(new Error("Failed")) : original(event, input)));
    });
    const alert = studio(octave).getByRole("alert");
    await approvedButton(octave, "A2").click();
    await expect(alert).toHaveText("The approval was not removed. Try again.");
    await expect(approvedState(octave)).toHaveText("A2 is approved");
    expect(await tabNames()).toEqual([["A1", false], ["A2, approved", true], ["B1", false]]);
    await octave.screenshot("91c-not-removed");
    await approvedButton(octave, "A2").click();
    await expect(approve("A2")).toBeVisible();
    await expect(alert).toHaveCount(0);
    await approve("A2").click();
    await expect(alert).toHaveText("The approval was not saved. Try again.");
    await expect(approvedState(octave)).toHaveText("A2 is not approved");
    await approve("A2").click();
    await expect(approvedState(octave)).toHaveText("A2 is approved");
    await expect(alert).toHaveCount(0);
  });

  await test.step("another version offers to replace it, and its tab keeps the check", async () => {
    await inStudio(octave, "A1").click();
    await expect(approve("A1")).toHaveText("Replace A2");
    await expect(approvedState(octave)).toHaveText(/ is not approved$/);
    expect(await tabNames()).toEqual([["A1", false], ["A2, approved", true], ["B1", false]]);
    await octave.screenshot("92-replace");
    await approve("A1").click();
    await expect(approvedState(octave)).toHaveText(/ is approved$/);
    await expect.poll(tabNames).toEqual([["A1, approved", true], ["A2", false], ["B1", false]]);
  });

  await test.step("each screen has a check of its own", async () => {
    await inStudio(octave, "B1").click();
    await expect(approve("B1")).toHaveText("Approve");
    await approve("B1").click();
    await expect.poll(tabNames).toEqual([["A1, approved", true], ["A2", false], ["B1, approved", true]]);
    await expect(preview(octave, "B1").getByRole("heading")).toHaveText("List");
    await octave.screenshot("93-two-screens");
  });

  await test.step("removing one leaves the other screen alone, and does not bring back what it replaced", async () => {
    await inStudio(octave, "A1, approved").click();
    await approvedButton(octave, "A1").click();
    await expect.poll(tabNames).toEqual([["A1", false], ["A2", false], ["B1, approved", true]]);
    await expect(approve("A1")).toHaveText("Approve");
    await toggle(octave).click();
    await expect(studio(octave)).toHaveCount(0);
    await toggle(octave).click();
    await expect(approvedState(octave)).toHaveText("A1 is not approved");
    await inStudio(octave, "B1, approved").click();
    await expect(approvedButton(octave, "B1")).toBeVisible();
    await inStudio(octave, "A1").click();
    await approve("A1").click();
    await expect.poll(tabNames).toEqual([["A1, approved", true], ["A2", false], ["B1, approved", true]]);
    await inStudio(octave, "B1, approved").click();
  });

  await test.step("More actions removes an approval as well", async () => {
    await inStudio(octave, "More actions").click();
    await inStudio(octave, "Remove B1 from selection").click();
    await expect(approve("B1")).toHaveText("Approve");
    await expect(approvedState(octave)).toHaveText(/ is not approved$/);
    await expect.poll(tabNames).toEqual([["A1, approved", true], ["A2", false], ["B1", false]]);
  });

  await test.step("the narrowest pane has room for it", async () => {
    await inStudio(octave, "A1, approved").click();
    const divider = (await window.getByRole("separator", { name: "Resize Design Studio" }).boundingBox())!;
    await window.mouse.move(divider.x + divider.width / 2, 400);
    await window.mouse.down();
    await window.mouse.move(divider.x + 900, 400, { steps: 4 });
    await window.mouse.up();
    await expect.poll(() => width(octave, ".studio")).toBe(280);
    const [pane, state] = [(await studio(octave).boundingBox())!, (await approvedButton(octave, "A1").boundingBox())!];
    expect(state.x).toBeGreaterThanOrEqual(pane.x);
    expect(state.x + state.width).toBeLessThanOrEqual(pane.x + pane.width);
    // Beside the other controls, not on a third line.
    const more = (await inStudio(octave, "More actions").boundingBox())!;
    expect(Math.abs(state.y + state.height / 2 - more.y - more.height / 2)).toBeLessThanOrEqual(2);
    await octave.screenshot("94-approved-narrowest");
    await approvedButton(octave, "A1").hover();
    await expect.poll(shownLabel).toEqual(["Remove approval"]);
    await octave.screenshot("95-remove-narrowest");
    // Just wide enough for one line again.
    await window.locator(".studio").evaluate((element) => { (element as unknown as { style: { width: string } }).style.width = "312px"; });
    await expect.poll(() => width(octave, ".studio")).toBe(312);
    const [wider, neighbor] = [(await approvedButton(octave, "A1").boundingBox())!, (await inStudio(octave, "More actions").boundingBox())!];
    expect(Math.abs(wider.y + wider.height / 2 - neighbor.y - neighbor.height / 2)).toBeLessThanOrEqual(2);
    await window.locator(".studio").evaluate((element) => { (element as unknown as { style: { width: string } }).style.width = "280px"; });
    await inStudio(octave, "A2").click();
    const [replace, beside] = [(await approve("A2").boundingBox())!, (await inStudio(octave, "More actions").boundingBox())!];
    expect(Math.abs(replace.y + replace.height / 2 - beside.y - beside.height / 2)).toBeLessThanOrEqual(2);
  });
  await octave.quit();
});

test("a request says which page it means, and a passage in a long page can be found again", async ({ lab }) => {
  const octave = await lab.open("requests");
  const { page: window } = octave;
  await openDiagnostics(octave);
  await octave.message.fill("");
  await toggle(octave).click();
  await inStudio(octave, "Paste HTML").click();
  await paste(octave, page("Pasted list"));
  await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Pasted list");

  await test.step("a page without a file goes along, and its change arrives as a file", async () => {
    await octave.message.fill("What is good about it?");
    await send(octave, answerSteps);
    expect(await lastRequest(octave)).toMatch(/^Selected in the Studio: mockup A1 “Pasted list”\n\nThis is its page:\n\n```html\n[^]*<title>Pasted list<\/title>[^]*\n```\n\n---\n\nWhat is good about it\?$/);
    // People read which one it was, and not its markup.
    await expect(window.locator(".bubble").last()).toHaveText(/^A1 Pasted list\s*What is good about it\?$/);
    await octave.message.fill("Change the mockup to warmer colors");
    await send(octave, designSteps);
    // The same agent has it already.
    expect(await lastRequest(octave)).toBe("Selected in the Studio: mockup A1 “Pasted list”\nIts page is in an earlier message.\n\n---\n\nChange the mockup to warmer colors");
    await chooseLatest(octave);
    await expect(preview(octave, "B1").getByRole("heading")).toHaveText("Calm list, warmer");
  });

  await test.step("HTML in a reply is code, and nothing offers or saves it as a design", async () => {
    const before = (await workspace(octave)).designs;
    await octave.message.fill("Show an example in a ```html block");
    await send(octave, htmlSteps);
    const reply = window.getByTestId("reply").last();
    await expect(reply.locator("pre code.language-html")).toContainText("<title>Calm list</title>");
    await expect(reply.getByText("Sample agent")).toBeVisible();
    await expect(window.locator("article[data-run]").last().locator(".reply-designs")).toHaveCount(0);
    await expect(window.getByRole("region", { name: /Designs? in this reply/ })).toHaveCount(0);
    await expect(window.locator(".thread").getByRole("button", { name: /^Open (as|in Studio|\d)|New direction/ })).toHaveCount(0);
    expect((await workspace(octave)).designs).toEqual(before);
    await octave.screenshot("61-html-reply");
  });

  await test.step("a source inside the page scrolls its block as well, and the Studio is still there after Ideas", async () => {
    const entryId = (await workspace(octave)).entries.findLast(({ role, discussionId }) => role === "agent" && discussionId === fixtureIds.diagnostics)!.id;
    await window.evaluate(
      ([discussionId, projectId, entry]) => (globalThis as unknown as Window).octave.ideas.save("idea-far", projectId!, "Rules", { discussionId: discussionId!, entryId: entry!, quote: "Fare rules", start: null }),
      [fixtureIds.diagnostics, fixtureIds.octave, entryId],
    );
    await resize(octave, 840, 480);
    await button(octave, "Octave menu").click();
    await window.locator(".sidebar").getByRole("button", { name: "Ideas", exact: true }).click();
    await button(octave, "Back to chat").click();
    await expect(studio(octave)).toBeVisible();
    await button(octave, "Octave ideas").click();
    await window.getByRole("button", { name: /Rules/, expanded: false }).click();
    await window.getByRole("region", { name: "Where it came from" }).getByRole("button", { name: "Agent diagnostics" }).click();
    const isSeen = `(() => {
      const [range] = CSS.highlights.get("source") ?? [];
      if (!range) return false;
      const [passage, block, thread] = [range, range.startContainer.parentElement.closest("pre"), document.querySelector(".thread")].map((part) => part.getBoundingClientRect());
      return [block, thread].every((area) => passage.top >= area.top && passage.bottom <= area.bottom);
    })()`;
    await expect.poll(() => window.evaluate(isSeen)).toBe(true);
  });

  await test.step("a page that cannot be read is not left out in silence", async () => {
    await octave.message.fill("");
    await octave.quit();
    const again = await lab.open("requests");
    await openDiagnostics(again);
    await again.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", (event, input) => (input.type === "design.get" ? Promise.reject(new Error("Failed")) : original(event, input)));
    });
    await toggle(again).click();
    // The pasted page has no file that a path could name.
    await openCard(again, "A1");
    // The agent of this window's messages has the page. Another discussion has one that no agent got.
    await startPaste(again);
    await paste(again, page("Never sent"), "New direction on its own");
    await expect(activeVersion(again)).toHaveText("C1");
    await again.message.fill("Darker");
    await again.message.press("ControlOrMeta+Enter");
    await expect(again.page.locator(".composer [role=status]")).toContainText("could not be read, so nothing was sent");
    await expect(again.message).toHaveValue("Darker");
    await again.quit();
  });
});

test("Studio resolves images added by scripts from the mockup page", async ({ lab }) => {
  const octave = await lab.open("images");
  await openDiagnostics(octave);
  const dir = join(lab.root, "profiles", "images", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "meter", "v1");
  mkdirSync(dir, { recursive: true });
  const dot = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="teal"/></svg>';
  writeFileSync(join(dir, "design.json"), JSON.stringify({ title: "Meter" }));
  writeFileSync(join(dir, "dot.svg"), dot);
  writeFileSync(join(dir, "..", "shared dot.svg"), dot);
  writeFileSync(join(dir, "index.html"), `<style>span {display:inline-block;width:32px;height:32px;background:url(dot.svg)}</style>
    <img src="dot.svg"><span></span><b></b><img id="later"><button>Show</button>
    <script>
      document.addEventListener("securitypolicyviolation", event => {
        if (event.violatedDirective === "img-src") document.body.dataset.blocked = event.blockedURI;
      });
      new Image().src = "https://example.invalid/icon.svg";
      document.querySelector("b").innerHTML = '<img src="./dot.svg">';
      document.querySelector("button").onclick = () => document.querySelector("#later").src = "../shared%20dot.svg?v=2";
    </script>`);
  await octave.message.fill("Add a meter");
  await send(octave, 4);
  await octave.page.locator(".reply-designs button").first().click();
  const frame = preview(octave, "A1");
  await expect(frame.locator("img").first()).toHaveJSProperty("naturalWidth", 32);
  await expect(frame.locator("span")).toHaveCSS("background-image", /data:image/);
  await expect(frame.locator("body")).toHaveAttribute("data-blocked", /example\.invalid/);
  await expect(frame.locator("b img")).toHaveJSProperty("naturalWidth", 32);
  await paneSettled(octave.page);
  await octave.screenshot("studio-images");
  await frame.locator("button").click();
  await expect(frame.locator("#later")).toHaveJSProperty("naturalWidth", 32);
  await octave.screenshot("studio-images-click");
  await octave.quit();
});

test("Brainstorm discovers interactive files and edits the approved revision in place", async ({ lab }) => {
  const octave = await lab.open("brainstorm");
  await openDiagnostics(octave);
  const dir = join(lab.root, "profiles", "brainstorm", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "meter", "v1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "design.json"), JSON.stringify({ title: "Meter" }));
  writeFileSync(join(dir, "dot.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle r="6"/></svg>');
  writeFileSync(join(dir, "styles.css"), "button { color: rgb(1, 2, 3) }");
  writeFileSync(join(dir, "index.html"), '<link rel="stylesheet" href="styles.css"><img src="dot.svg"><button>Check</button><script src="script.js"></script>');
  const script = (label: string) => writeFileSync(join(dir, "script.js"), `document.querySelector("button").onclick = function() { this.textContent = "${label} " + typeof window.octave; }`);
  script("First");
  await octave.message.fill("Make an interactive meter");
  await send(octave, 4);
  await expect(studio(octave)).toHaveCount(0);
  const rows = octave.page.locator(".reply-designs button");
  await expect(rows).toHaveText([/MeterCreated · A1/]);
  await rows.first().click();
  const frame = preview(octave, "A1");
  const button = frame.locator("button");
  await expect(button).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(frame.locator("img")).toHaveJSProperty("naturalWidth", 12);
  await paneSettled(octave.page);
  await clickInFrame(button);
  await expect(button).toHaveText("First undefined");
  await inStudio(octave, "Approve A1").click();
  script("Second");
  await octave.message.fill("Change the button");
  await send(octave, 4);
  await expect(rows).toHaveText([/Created · A1/, /Updated · A1/]);
  await expect(button).toHaveText("Check");
  await clickInFrame(button);
  await expect(button).toHaveText("Second undefined");
  const { designs } = await workspace(octave);
  expect(designs.revisions).toHaveLength(1);
  expect(designs.approvals[0]?.revisionId).toBe(designs.revisions[0]?.id);
  await inStudio(octave, "Canvas").click();
  await branchCard(octave, "A1");
  await openCard(octave, "B1");
  const copy = preview(octave, "B1");
  await expect(copy.locator("img")).toHaveJSProperty("naturalWidth", 12);
  await clickInFrame(copy.locator("button"));
  await expect(copy.locator("button")).toHaveText("Second undefined");
  const path = (await workspace(octave)).designs.revisions.at(-1)!.studio!.path;
  const branch = join(dir, "..", "..", path);
  writeFileSync(join(branch, "design.json"), "{");
  await octave.message.fill("Review the metadata");
  await send(octave, 4);
  await expect(studio(octave).getByRole("alert")).toContainText(path);
  await expect(copy.locator("button")).toHaveText("Second undefined");
  rmSync(branch, { recursive: true });
  await octave.message.fill("Remove the copy");
  await send(octave, 4);
  await expect(approvedState(octave)).toHaveText(/ is approved$/);
  await expect(studio(octave).getByRole("alert")).toHaveCount(0);
  expect((await workspace(octave)).designs.revisions).toHaveLength(1);
});

test("reply mockups open on demand and keep the preview across layout changes", async ({ lab }) => {
  const octave = await lab.open("mockups");
  await openDiagnostics(octave);
  const { page: window } = octave;
  const root = join(lab.root, "profiles", "mockups", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio");
  const save = (name: string, title: string, value: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "design.json"), JSON.stringify({ title }));
    writeFileSync(join(dir, "index.html"), `<style>body{background:#eef0f7;display:grid;place-items:center}main{background:white;border-radius:20px;padding:48px;font:32px system-ui}input{display:block;margin-top:24px;padding:16px}</style><main>${title}<input value="${value}"></main>`);
  };
  await resize(octave, 1440, 900);
  save("modal", "New discussion modal", "First");
  await octave.message.fill("Show a modal");
  await send(octave, 4);
  await octave.message.fill("Make it compact and add a panel");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(window.locator(".bubble")).toHaveCount(2);
  save("modal", "New discussion modal", "Second");
  save("panel", "Discussion side panel", "Panel");
  await octave.finishLatest(2);
  await expect(window.locator(".reply-designs button")).toHaveCount(1);
  await octave.finishLatest(2);
  const rows = window.locator(".reply-designs button");
  await expect(rows).toHaveText([/Created · A1/, /Updated · A1/, /Created · B1/]);
  await expect(studio(octave)).toHaveCount(0);
  for (const row of await rows.all()) await expect(row.frameLocator("iframe").locator("main")).toBeVisible();
  await octave.screenshot("mockups-closed");
  await rows.last().click();
  await expect(preview(octave, "B1").locator("input")).toHaveValue("Panel");
  await expect(rows.last()).toHaveAttribute("aria-current", "true");
  await octave.screenshot("mockups-split");
  await rows.nth(1).click();
  const field = preview(octave, "A1").locator("input");
  await expect(field).toHaveValue("Second");
  await field.fill("Kept");
  await expect(window.locator(".reply-designs [aria-current]")).toHaveCount(1);
  const isOver = () => studio(octave).evaluate((element: any) => (globalThis as any).getComputedStyle(element.parentElement).position === "absolute");
  // The sidebar alone can take the layout across the threshold.
  await resize(octave, 1060, 700);
  await expect.poll(isOver).toBe(false);
  await window.getByRole("separator", { name: "Resize sidebar" }).press("ArrowRight");
  await expect.poll(isOver).toBe(true);
  await expect(field).toHaveValue("Kept");
  await resize(octave, 760, 600);
  await expect(field).toHaveValue("Kept");
  await octave.screenshot("mockups-overlay");
  // Exercise the same narrow viewport as the design reference in this disposable window.
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setMinimumSize(640, 480));
  await resize(octave, 640, 600);
  await expect.poll(isOver).toBe(true);
  for (const name of ["Approve A1", "More actions", "Close Design Studio"]) await expect(inStudio(octave, name)).toBeInViewport({ ratio: 1 });
  await octave.screenshot("mockups-small");
  await resize(octave, 1440, 900);
  await expect.poll(isOver).toBe(false);
  await expect(field).toHaveValue("Kept");
  await test.step("a dialog of the page closes first", async () => {
    await clickInFrame(field);
    await field.evaluate((element: any) => {
      const dialog = element.ownerDocument.createElement("dialog");
      element.after(dialog);
      dialog.showModal();
    });
    const dialog = preview(octave, "A1").locator("dialog[open]");
    await expect(dialog).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(openPane(window)).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(studio(octave)).toHaveCount(0);
  });
  await rows.nth(1).click();
  await expect(field).toBeVisible();
  await resize(octave, 760, 600);
  await expect.poll(isOver).toBe(true);
  await clickInFrame(field);
  await expect(field).toBeFocused();
  await window.keyboard.press("Escape");
  await expect(studio(octave)).toHaveCount(0);
  for (const width of [1440, 760]) {
    await resize(octave, width, 700);
    await rows.first().click();
    await expect.poll(isOver).toBe(width === 760);
    await inStudio(octave, "Close Design Studio").press("Escape");
    await expect(studio(octave)).toHaveCount(0);
    await expect(rows.first()).toBeFocused();
  }
  await rows.last().click();
  await expect.poll(isOver).toBe(true);
  // The message field stays free, so nobody has to close the Studio to write about what it shows.
  await octave.message.click();
  await octave.message.fill("Make it wider");
  await send(octave, 4);
  expect(await lastRequest(octave)).toBe("Selected in the Studio: mockup B1 “Discussion side panel” (./studio/panel/index.html)\n\n---\n\nMake it wider");
  await inStudio(octave, "Close Design Studio").click();
  await expect(studio(octave)).toHaveCount(0);
  await octave.quit();
  const again = await lab.open("mockups");
  await openDiagnostics(again);
  await expect(again.page.locator(".reply-designs button")).toHaveText([/Created · A1/, /Updated · A1/, /Created · B1/]);
});

const warningRequest = "Could we add a button to this warning so the agent can check what went wrong?";

test("quick replies are chosen one by one and go out with the text as one message", async ({ lab }) => {
  const octave = await lab.open("quick");
  await openDiagnostics(octave);
  await resize(octave, 1360, 840);
  await octave.message.fill(warningRequest);
  await send(octave, 2);
  const choice = button(octave, "Use this wording");
  await expect(octave.reply.last()).toContainText("investigation");
  await expect(octave.reply.last()).not.toContainText("<sug");
  await octave.finishLatest(1);
  await expect(choice).toHaveCount(0);
  await octave.finishLatest(1);
  await expect(choice).toBeVisible();
  await expect(octave.reply.last()).not.toContainText("suggestions");
  await octave.page.reload();
  await openDiagnostics(octave);
  await expect(choice).toBeVisible();
  await expect(octave.message).toHaveValue("");
  await octave.message.click();
  await expect(octave.message).toBeFocused();
  await expect(choice).toBeVisible();
  await expect(choice).toBeInViewport();
  await octave.screenshot("quick-focused");
  const composer = octave.page.locator(".composer");
  const sendButton = button(octave, "Send");
  const shorter = button(octave, "Try a shorter label");
  const others = button(octave, "Check other warnings");
  const picked = octave.page.getByRole("group", { name: "Selected replies" }).getByRole("button");
  const status = composer.getByRole("status");
  const bubbles = octave.page.locator(".bubble");
  const sentBefore = await bubbles.count();
  await expect(sendButton).toBeDisabled();
  await octave.screenshot("quick-none");
  // Two that compete, and a third, in any order.
  await others.click();
  await choice.click();
  await shorter.click();
  for (const reply of [choice, shorter, others]) await expect(reply).toHaveAttribute("aria-pressed", "true");
  await expect(picked).toHaveText(["Use this wording", "Try a shorter label", "Check other warnings"]);
  await expect(status).toHaveText("3 selected");
  await octave.message.fill("Keep it calm");
  await shorter.click();
  await expect(shorter).toHaveAttribute("aria-pressed", "false");
  await expect(octave.message).toHaveValue("Keep it calm");
  await button(octave, "Remove Use this wording").click();
  await expect(choice).toHaveAttribute("aria-pressed", "false");
  await expect(choice).toBeFocused();
  await expect(octave.message).toHaveValue("Keep it calm");
  await choice.press("Space");
  await expect(picked).toHaveText(["Use this wording", "Check other warnings"]);
  await expect(bubbles).toHaveCount(sentBefore);
  await octave.screenshot("quick-two-and-text");
  await resize(octave, 760, 840);
  await expect(others).toBeInViewport();
  await octave.screenshot("quick-narrow");
  await resize(octave, 1360, 840);
  // Another discussion has its own message, and this one is still here afterwards.
  await octave.row("OES", "Passenger types").click();
  await expect(picked).toHaveCount(0);
  await openDiagnostics(octave);
  await expect(picked).toHaveCount(2);
  await button(octave, "Clear selection").click();
  await expect(picked).toHaveCount(0);
  await expect(octave.message).toBeFocused();
  await expect(octave.message).toHaveValue("Keep it calm");
  await octave.message.fill("");
  await expect(sendButton).toBeDisabled();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#c2577a"/></svg>';
  await composer.locator('input[type="file"]').setInputFiles({ name: "shape.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) });
  await expect(composer.locator(".images img")).toBeVisible();
  await expect(choice).toBeVisible();
  await button(octave, "Remove shape.svg").click();
  await expect(choice).toBeVisible();
  await expect(octave.page.frameLocator(".reply-designs iframe").locator("aside")).toBeVisible();
  await octave.screenshot("quick-choice");
  await octave.page.locator(".reply-designs .thumbnail").click();
  const action = studio(octave).frameLocator("iframe").getByRole("button");
  await paneSettled(octave.page);
  await action.click();
  await expect(action).toHaveText("Checking…");
  await octave.screenshot("quick-studio");
  await toggle(octave).click();
  await octave.message.click();
  await octave.page.getByTestId("thread").focus();
  await expect(octave.message).not.toBeFocused();
  await expect(choice).toBeVisible();
  await octave.message.click();
  await expect(octave.message).toBeFocused();
  await choice.click();
  await expect(bubbles).toHaveCount(sentBefore);
  await expect(sendButton).toBeEnabled();
  await choice.press("ControlOrMeta+Enter");
  await expect(choice).toHaveCount(0);
  await expect(picked).toHaveCount(0);
  await expect(octave.page.locator(".bubble").last()).toHaveText("Use this wording");
  await octave.finishLatest(answerSteps);
  await expect(choice).toHaveCount(0);
  await expect(approvals(octave)).toHaveCount(0);
  await expect(octave.page.locator(".bubble").filter({ hasText: /^Use this wording$/ })).toHaveCount(1);
  await octave.screenshot("quick-sent");
});

test("quick replies stay visible with comments and send them with the reply", async ({ lab }) => {
  const octave = await lab.open("quick-comments");
  await openDiagnostics(octave);
  await resize(octave, 1360, 840);
  await octave.message.fill(warningRequest);
  await send(octave, 4);
  const choice = button(octave, "Use this wording");
  await expect(choice).toBeVisible();
  await octave.reply.last().getByText("Ask agent to check", { exact: true }).dblclick();
  await octave.page.getByRole("textbox", { name: "Comment", exact: true }).fill("Shorten this");
  await expect(choice).toBeVisible();
  await button(octave, /^Add comment/).click();
  const remove = button(octave, "Remove comment: Shorten this");
  await expect(remove).toBeVisible();
  await expect(choice).toBeVisible();
  await octave.screenshot("quick-comment");
  await choice.click();
  await expect(remove).toBeVisible();
  await button(octave, "Check other warnings").click();
  await octave.message.fill("Then we are done");
  await expect(octave.page.locator(".composer").getByRole("status")).toHaveText("2 selected · Sends with 1 comment");
  await button(octave, "Send").click();
  await expect(remove).toHaveCount(0);
  await expect(octave.message).toHaveValue("");
  await expect(button(octave, "Remove Use this wording")).toHaveCount(0);
  const sent = octave.page.locator(".bubble").filter({ hasText: "Use this wording" });
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText("Shorten this");
  await expect(sent).toContainText("Use this wording. Check other warnings");
  await expect(sent).toContainText("Then we are done");
  await octave.finishLatest(answerSteps);
  await octave.screenshot("quick-comment-sent");
});

/** A key as the system sends it. The one of the test driver goes past the main process. */
const pressEscape = (octave: Instance) => octave.app.evaluate(({ BrowserWindow }) => {
  const { webContents } = BrowserWindow.getAllWindows()[0]!;
  for (const type of ["keyDown", "keyUp"] as const) webContents.sendInputEvent({ type, keyCode: "Escape" });
});

test("Escape in a mockup without scripts closes the Studio, after a selection of sessions", async ({ lab }) => {
  const octave = await lab.open("static-escape");
  const window = octave.page;
  await openDiagnostics(octave);
  await window.evaluate(async ([id, html]) => {
    await (globalThis as unknown as Window).octave.designs.add({ revisionId: "static", discussionId: id!, title: "Static", html: html!, source: { kind: "paste" }, place: { type: "separate" } });
  }, [fixtureIds.diagnostics, page("Static", "<input>")]);
  await octave.message.fill("Not sent yet");
  for (const width of [1440, 760]) await test.step(`at ${width}`, async () => {
    await resize(octave, width, 700);
    await toggle(octave).click();
    await paneSettled(window);
    await expect(window.locator(".preview iframe")).toHaveAttribute("sandbox", "");
    const focusPage = () => expect(async () => {
      await preview(octave, "A1").locator("input").click();
      await expect(window.locator(".preview iframe")).toBeFocused({ timeout: 200 });
    }).toPass();
    await octave.row("OES", "Passenger types").click({ modifiers: ["ControlOrMeta"] });
    const selected = window.locator('.sidebar [aria-pressed="true"]');
    await expect(selected).not.toHaveCount(0);
    await focusPage();
    await pressEscape(octave);
    await expect(selected).toHaveCount(0);
    await expect(openPane(window)).toHaveCount(1);
    await focusPage();
    await octave.screenshot(`static-escape-before-${width}`);
    await pressEscape(octave);
    await expect(studio(octave)).toHaveCount(0);
    await expect(octave.message).toHaveValue("Not sent yet");
    await octave.screenshot(`static-escape-after-${width}`);
  });
  await octave.quit();
});
