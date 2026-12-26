import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { parseTerminalCommand, terminalChannels, type TerminalCommand, type TerminalEvent, type TerminalResults } from "@octave/contracts/terminal";
import type { ExternalApps } from "./external-apps.ts";
import type { Terminals } from "./terminals.ts";

interface TerminalIpcOptions {
  ipcMain: IpcMain;
  terminals: Terminals;
  apps: ExternalApps;
  /** Only the window of the workspace. A shell can do everything that the person can. */
  isTrusted: (event: IpcMainInvokeEvent) => boolean;
}

/** Connects a page to the terminals. A channel of its own keeps what is typed and printed out of the workspace events. */
export function registerTerminalIpc({ ipcMain, terminals, apps, isTrusted }: TerminalIpcOptions) {
  const known = new WeakSet<WebContents>();
  /** A page that reloads or crashes says nothing. Its view would then hold the output back forever. */
  const follow = (page: WebContents) => {
    if (known.has(page)) return;
    known.add(page);
    const forget = () => terminals.hideAllOf(page);
    page.on("destroyed", forget);
    page.on("render-process-gone", forget);
    page.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) forget();
    });
  };

  const handle = (command: TerminalCommand, page: WebContents): TerminalResults[TerminalCommand["type"]] | Promise<TerminalResults[TerminalCommand["type"]]> => {
    switch (command.type) {
      case "terminal.open": {
        follow(page);
        const send = (event: TerminalEvent) => {
          if (!page.isDestroyed()) page.send(terminalChannels.event, event);
        };
        return terminals.open(command, { owner: page, send });
      }
      case "terminal.input":
        terminals.input(command.viewId, command.data);
        return null;
      case "terminal.resize":
        terminals.resize(command.viewId, command);
        return null;
      case "terminal.drawn":
        terminals.reportDrawn(command.viewId, command.count);
        return null;
      case "terminal.visible":
        terminals.setVisible(command.viewId, command.isVisible);
        return null;
      case "terminal.hide":
        terminals.hide(command.viewId);
        return null;
      case "terminal.stop":
        return terminals.stopFor(command.discussionId).then(() => null);
      case "open-in.list":
        return apps.list();
      case "open-in.launch":
        return apps.open(command.discussionId, command.destination);
    }
  };

  ipcMain.handle(terminalChannels.command, (event, input: unknown) => {
    if (!isTrusted(event)) throw new Error("This page may not use the terminal");
    return handle(parseTerminalCommand(input), event.sender);
  });
  return () => ipcMain.removeHandler(terminalChannels.command);
}
