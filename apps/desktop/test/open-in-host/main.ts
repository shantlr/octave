/** A window with only what Open in needs, which no page of Octave has yet. `run.ts` and the scenario build it for themselves. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain, Menu, session } from "electron";
import { Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import { ExternalApps, registerTerminalIpc, Terminals } from "../../src/main/terminal/index.ts";
import { createResolver } from "./implementation.ts";
import { hostVariable, type HostLaunch } from "./launch.ts";

const launch = JSON.parse(process.env[hostVariable]!) as HostLaunch;
const folder = (name: string) => {
  const path = join(launch.profile, name);
  mkdirSync(path, { recursive: true });
  return path;
};
app.setName("Octave Open in host");
app.setPath("userData", folder("user-data"));
app.setPath("sessionData", folder("session"));
app.setPath("logs", folder("logs"));
app.setPath("crashDumps", folder("crashes"));
app.commandLine.appendSwitch("use-mock-keychain");

const address = pathToFileURL(join(import.meta.dirname, "page/index.html")).href;

const worktrees = new Worktrees({ root: launch.root });
const resolve = createResolver(worktrees, (id) => launch.discussions.find((known) => known.id === id)?.key);
// The page starts none. The channel belongs to both.
const terminals = new Terminals({ resolve: () => Promise.resolve({ status: "unavailable", code: "none", message: "There is no terminal here." }), folder: folder("data") });
const launches: string[][] = [];
const apps = new ExternalApps({
  resolve,
  ...(launch.fakeApps && {
    launch: (file: string, args: string[]) => {
      launches.push([file, ...args]);
      return Promise.resolve();
    },
  }),
});
Object.assign(globalThis, { openInHost: { launches } });

let window: BrowserWindow | undefined;
const isTrusted = (event: Electron.IpcMainInvokeEvent) => event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === address;

function openWindow() {
  window = new BrowserWindow({ width: 1340, height: 840, minWidth: 760, minHeight: 480, show: false, title: "Octave Open in host", webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: !launch.hidden } });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.once("ready-to-show", () => !launch.hidden && window?.show());
  window.on("closed", () => (window = undefined));
  void window.loadURL(address);
}

registerTerminalIpc({ ipcMain, terminals, apps, isTrusted });
ipcMain.handle("host:discussions", () => launch.discussions.map(({ id, title, key }) => ({ id, title, hasImplementation: key !== undefined })));
app.on("window-all-closed", () => app.quit());

void app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  if (process.platform === "darwin") Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  openWindow();
});
