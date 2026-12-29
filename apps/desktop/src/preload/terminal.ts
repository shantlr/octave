import type { IpcRenderer } from "electron";
import { terminalChannels, type TerminalBridge, type TerminalCommand, type TerminalEvent, type TerminalResults } from "@octave/contracts/terminal";

/** For the preload script of the host: `contextBridge.exposeInMainWorld("octaveTerminal", createTerminalBridge(ipcRenderer))`. */
export function createTerminalBridge(ipcRenderer: IpcRenderer): TerminalBridge {
  const send = <Type extends TerminalCommand["type"]>(command: Extract<TerminalCommand, { type: Type }>): Promise<TerminalResults[Type]> => ipcRenderer.invoke(terminalChannels.command, command);
  return {
    getState: () => send({ type: "terminal.state" }),
    getFolder: (place) => send({ type: "terminal.folder", ...place }),
    startShell: (place, tabId, viewId, size) => send({ type: "terminal.start-shell", ...place, tabId, viewId, ...size }),
    run: (place, commandId, size, answer) => send({ type: "terminal.run", ...place, commandId, answer, ...size }),
    restart: (tabId, answer) => send({ type: "terminal.restart", tabId, answer }),
    stop: (tabId) => send({ type: "terminal.stop", tabId }),
    close: (tabId, isConfirmed) => send({ type: "terminal.close", tabId, isConfirmed }),
    order: (place, tabIds) => send({ type: "terminal.order", ...place, tabIds }),
    show: (tabId, viewId, size) => send({ type: "terminal.show", tabId, viewId, ...size }),
    input: (viewId, data) => send({ type: "terminal.input", viewId, data }),
    resize: (viewId, size) => send({ type: "terminal.resize", viewId, ...size }),
    reportDrawn: (viewId, count) => send({ type: "terminal.drawn", viewId, count }),
    setVisible: (viewId, isVisible) => send({ type: "terminal.visible", viewId, isVisible }),
    hide: (viewId) => send({ type: "terminal.hide", viewId }),
    listCommands: (place) => send({ type: "terminal.commands", ...place }),
    getCommand: (place, commandId) => send({ type: "terminal.saved-command", ...place, commandId }),
    saveCommand: (place, commandId, draft) => send({ type: "terminal.save-command", ...place, commandId, draft }),
    deleteCommand: (place, commandId) => send({ type: "terminal.delete-command", ...place, commandId }),
    getScripts: (place) => send({ type: "terminal.scripts", ...place }),
    listDestinations: () => send({ type: "open-in.list" }),
    openIn: (discussionId, destination) => send({ type: "open-in.launch", discussionId, destination }),
    onEvent: (listener) => {
      // The Electron event object stays here. It would give the page access to the sender.
      const receive = (_event: unknown, value: TerminalEvent) => listener(value);
      ipcRenderer.on(terminalChannels.event, receive);
      return () => void ipcRenderer.off(terminalChannels.event, receive);
    },
  };
}
