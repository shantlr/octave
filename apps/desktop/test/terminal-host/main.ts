/** A window with only what the terminal needs. Not a part of Octave: `run.ts` and the scenario build it for themselves. */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, session } from "electron";
import { Worktrees, WorktreeError } from "../../../../packages/core/src/worktrees/index.ts";
import { ExternalApps, registerTerminalIpc, Terminals, type TerminalRecord } from "../../src/main/terminal/index.ts";
import { cleanUp, createResolver, isBusy } from "./implementation.ts";
import { hostVariable, type HostLaunch } from "./launch.ts";

const launch = JSON.parse(process.env[hostVariable]!) as HostLaunch;
const folder = (name: string) => {
  const path = join(launch.profile, name);
  mkdirSync(path, { recursive: true });
  return path;
};
app.setName("Octave terminal host");
app.setPath("userData", folder("user-data"));
app.setPath("sessionData", folder("session"));
app.setPath("logs", folder("logs"));
app.setPath("crashDumps", folder("crashes"));
app.commandLine.appendSwitch("use-mock-keychain");

const address = pathToFileURL(join(import.meta.dirname, "page/index.html")).href;
const discussion = (id: unknown) => launch.discussions.find((known) => known.id === id);
const write = (name: string, value: object) => appendFileSync(join(launch.profile, "logs", name), `${JSON.stringify(value)}\n`);

const worktrees = new Worktrees({ root: launch.root });
const resolve = createResolver(worktrees, (id) => discussion(id)?.key);
const record = (event: TerminalRecord) => write("terminal.jsonl", event);
const terminals = new Terminals({ resolve, record, ...(launch.shell && { shell: launch.shell }) });
const launches: string[][] = [];
const apps = new ExternalApps({
  resolve,
  record,
  ...(launch.fakeApps && {
    launch: (file: string, args: string[]) => {
      launches.push([file, ...args]);
      return Promise.resolve();
    },
  }),
});
Object.assign(globalThis, { terminalHost: { launches, inUse: () => terminals.inUse() } });

let window: BrowserWindow | undefined;
const isTrusted = (event: Electron.IpcMainInvokeEvent) => event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === address;

function openWindow() {
  window = new BrowserWindow({ width: 1340, height: 840, minWidth: 760, minHeight: 480, show: false, title: "Octave terminal host", webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: !launch.hidden } });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.once("ready-to-show", () => !launch.hidden && window?.show());
  window.on("closed", () => (window = undefined));
  void window.loadURL(address);
}

const ask = async (message: string, action: string) => {
  const { response } = await dialog.showMessageBox({ type: "warning", message, detail: "It ends without saving.", buttons: ["Keep it", action], defaultId: 0, cancelId: 0 });
  return response === 1;
};
const describe = (name: string | null) => `${name ?? "A program"} is still running in the terminal`;

registerTerminalIpc({ ipcMain, terminals, apps, isTrusted });
ipcMain.handle("host:discussions", () => launch.discussions.map(({ id, title, key }) => ({ id, title, hasImplementation: key !== undefined })));
/** Stands for the transcript that an agent would read. */
ipcMain.handle("host:message", (_event, id: string, text: string) => write(`transcript-${discussion(id)!.id}.jsonl`, { text }));
ipcMain.handle("host:clean-up", async (_event, id: string) => {
  const key = discussion(id)?.key;
  if (!key) return "There is no checkout.";
  try {
    const outcome = await cleanUp({ worktrees, terminals, key, confirm: ({ foreground }) => ask(describe(foreground), "Stop and clean up") });
    return outcome === "removed" ? "The checkout was removed. Its branch stays." : "";
  } catch (error) {
    return error instanceof WorktreeError ? (error.blockers[0]?.message ?? error.message) : "The terminal could not be stopped.";
  }
});

let state: "running" | "asking" | "stopping" | "stopped" = "running";
async function quit(hasToAsk: boolean) {
  if (state === "stopping" || state === "asking") return;
  if (hasToAsk) {
    state = "asking";
    const busy = (await terminals.inUse()).filter(isBusy);
    if (busy.length > 0 && !(await ask(describe(busy[0]!.foreground), "Stop and quit"))) {
      state = "running";
      return;
    }
  }
  state = "stopping";
  await terminals.close();
  worktrees.close();
  state = "stopped";
  app.quit();
}
app.on("before-quit", (event) => {
  if (state === "stopped") return;
  event.preventDefault();
  void quit(true);
});
// On macOS the shells go on without a window, as agents do.
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
app.on("activate", () => window ?? openWindow());

void app.whenReady().then(() => {
  // Nobody can answer a question of a launcher that ends the host.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void quit(false));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  if (process.platform === "darwin") Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  openWindow();
});
