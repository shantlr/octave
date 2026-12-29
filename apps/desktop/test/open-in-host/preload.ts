import { contextBridge, ipcRenderer } from "electron";
import { createTerminalBridge } from "../../src/preload/terminal.ts";

contextBridge.exposeInMainWorld("octaveTerminal", createTerminalBridge(ipcRenderer));
// Every right pane listens for it. There is no mockup here.
contextBridge.exposeInMainWorld("octave", { onPageEscape: () => () => {} });
contextBridge.exposeInMainWorld("openInHost", {
  getDiscussions: () => ipcRenderer.invoke("host:discussions"),
});
