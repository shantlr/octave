import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { channels } from "@octave/contracts";
import { app, BrowserWindow } from "electron";
import type { Launch } from "./launch.ts";
import { pdfAddress } from "./attachment-files.ts";
import { mockupPage } from "./mockup-pages.ts";

/** Chromium loads it into the frame of a PDF. */
const pdfViewer = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";

const rendererFolder = join(import.meta.dirname, "renderer");

interface Page {
  address: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}

export function createWindow(launch: Launch, onLoadFailed: () => void, { address, ...size }: Page = { address: pageAddress(launch), width: 1340, height: 840, minWidth: 760, minHeight: 480 }) {
  const window = new BrowserWindow({
    ...size,
    show: false,
    title: launch.profile.kind === "personal" ? "Octave" : `Octave · ${launch.profile.id}`,
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The viewer for PDFs, which has a process of its own. The page's policy says which frames can have one.
      plugins: true,
      backgroundThrottling: !launch.hidden,
      // A hidden test window cannot transition to a macOS fullscreen space.
      disableHtmlFullscreenWindowResize: launch.hidden,
    },
  });
  window.on("page-title-updated", (event) => event.preventDefault());
  // A window has one page, which may reload itself. Any other page would receive the bridge.
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== address) event.preventDefault();
  });
  // The only frames inside the page are previews of mockups and of attached PDFs. A link in one must not take it anywhere.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !mockupPage(event.url) && !pdfAddress(event.url) && !event.url.startsWith(pdfViewer)) event.preventDefault();
  });
  // A mockup without scripts cannot report the key itself, and its closed sandbox hides it from the page around it.
  window.webContents.on("before-input-event", (event, { type, key, isAutoRepeat, isComposing, shift, control, alt, meta }) => {
    if (type !== "keyDown" || isComposing || alt) return;
    const [mod, other] = process.platform === "darwin" ? [meta, control] : [control, meta];
    // Read here for every mockup, so no page can press it or keep it.
    if (key.toLowerCase() === "f" && shift && mod && !other) {
      if (!window.webContents.focusedFrame?.parent) return;
      // It can move the focus to the message. The same press would then arrive there as well, and count twice.
      event.preventDefault();
      if (!isAutoRepeat) window.webContents.send(channels.pageExpand);
      return;
    }
    if (key !== "Escape" || isAutoRepeat || shift || control || meta) return;
    const frame = window.webContents.focusedFrame;
    if (frame?.parent && !mockupPage(frame.url)) window.webContents.send(channels.pageEscape);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  void window.loadURL(address).catch((error: { code?: string }) => {
    // A reload or a closed window aborts the first load. Neither is a failure.
    if (!window.isDestroyed() && error.code !== "ERR_ABORTED") onLoadFailed();
  });
  return window;
}

export function focusWindow(window: BrowserWindow, launch: Launch) {
  if (launch.hidden) return;
  if (window.isMinimized()) window.restore();
  window.show();
  app.focus({ steal: true });
  window.focus();
}

/** Only the top frame of our own page in our own window may send commands. */
export function isTrustedSender(event: Electron.IpcMainInvokeEvent, window: BrowserWindow | undefined, address: string) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  if (event.senderFrame === null || event.senderFrame !== window.webContents.mainFrame) return false;
  return event.senderFrame.url === address;
}

/** Without a name, the page of the main window. */
export function pageAddress({ rendererUrl }: Launch, page?: string, parameters: Record<string, string> = {}) {
  if (page === undefined) return rendererUrl ?? pathToFileURL(join(rendererFolder, "index.html")).href;
  const url = rendererUrl === undefined ? pathToFileURL(join(rendererFolder, page)) : new URL(page, rendererUrl);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.href;
}
