import { contextBridge, ipcRenderer } from "electron";
import { createTerminalBridge } from "../../src/preload/terminal.ts";

contextBridge.exposeInMainWorld("octaveTerminal", createTerminalBridge(ipcRenderer));
// Every right pane listens for it. There is no mockup here.
contextBridge.exposeInMainWorld("octave", { onPageEscape: () => () => {} });
contextBridge.exposeInMainWorld("terminalHost", {
  getDiscussions: () => ipcRenderer.invoke("host:discussions"),
  sendMessage: (id: string, text: string) => ipcRenderer.invoke("host:message", id, text),
  cleanUp: (id: string) => ipcRenderer.invoke("host:clean-up", id),
});
