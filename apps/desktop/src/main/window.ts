import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow } from "electron";
import type { Launch } from "./launch.ts";

const rendererFile = join(import.meta.dirname, "renderer", "index.html");

export function createWindow(launch: Launch, onLoadFailed: () => void) {
  const window = new BrowserWindow({
    width: 1340,
    height: 840,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: `Octave · ${launch.profile.id}`,
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: !launch.hidden,
    },
  });
  window.on("page-title-updated", (event) => event.preventDefault());
  // Octave has one page, which may reload itself. Any other page would receive the bridge.
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== rendererAddress(launch)) event.preventDefault();
  });
  // The only frames inside the page are previews of mockups. A link in one must not take it anywhere.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  void window.loadURL(rendererAddress(launch)).catch((error: { code?: string }) => {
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
export function isTrustedSender(event: Electron.IpcMainInvokeEvent, window: BrowserWindow | undefined, launch: Launch) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  if (event.senderFrame === null || event.senderFrame !== window.webContents.mainFrame) return false;
  return event.senderFrame.url === rendererAddress(launch);
}

function rendererAddress(launch: Launch) {
  return launch.rendererUrl ?? pathToFileURL(rendererFile).href;
}
