import type { IpcRenderer } from "electron";
import { terminalChannels, type TerminalBridge, type TerminalCommand, type TerminalEvent, type TerminalResults } from "@octave/contracts/terminal";

/** For the preload script of the host: `contextBridge.exposeInMainWorld("octaveTerminal", createTerminalBridge(ipcRenderer))`. */
export function createTerminalBridge(ipcRenderer: IpcRenderer): TerminalBridge {
  const send = <Type extends TerminalCommand["type"]>(command: Extract<TerminalCommand, { type: Type }>): Promise<TerminalResults[Type]> => ipcRenderer.invoke(terminalChannels.command, command);
  return {
    open: (view) => send({ type: "terminal.open", ...view }),
    input: (viewId, data) => send({ type: "terminal.input", viewId, data }),
    resize: (viewId, size) => send({ type: "terminal.resize", viewId, ...size }),
    reportDrawn: (viewId, count) => send({ type: "terminal.drawn", viewId, count }),
    setVisible: (viewId, isVisible) => send({ type: "terminal.visible", viewId, isVisible }),
    hide: (viewId) => send({ type: "terminal.hide", viewId }),
    stop: (discussionId) => send({ type: "terminal.stop", discussionId }),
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
