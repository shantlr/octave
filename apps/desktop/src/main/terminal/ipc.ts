import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { parseTerminalCommand, terminalChannels, type TerminalCommand, type TerminalEvent, type TerminalResults } from "@octave/contracts/terminal";
import type { ExternalApps } from "./external-apps.ts";
import type { Terminals } from "./terminals.ts";

interface TerminalIpcOptions {
  ipcMain: IpcMain;
  terminals: Terminals;
  /** Without it, checkouts open in no other app. */
  apps?: ExternalApps;
  /** Only the window of the workspace. A shell can do everything that the person can. */
  isTrusted: (event: IpcMainInvokeEvent) => boolean;
}

/** Connects a page to the terminals. A channel of its own keeps what is typed and printed out of the workspace events. */
export function registerTerminalIpc({ ipcMain, terminals, apps, isTrusted }: TerminalIpcOptions) {
  const known = new WeakSet<WebContents>();
  const viewerFor = (page: WebContents) => ({
    owner: page,
    send: (event: TerminalEvent) => {
      if (!page.isDestroyed()) page.send(terminalChannels.event, event);
    },
  });
  const follow = (page: WebContents) => {
    if (known.has(page)) return;
    known.add(page);
    // It says nothing itself, and its view would hold the output back forever. Programs go on without a window.
    const forget = () => terminals.forget(page);
    page.on("destroyed", forget);
    page.on("render-process-gone", forget);
    // A reload is how a person gets rid of everything at once.
    page.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      forget();
      void terminals.endAll();
    });
  };

  const handle = (command: TerminalCommand, page: WebContents): TerminalResults[TerminalCommand["type"]] | Promise<TerminalResults[TerminalCommand["type"]]> => {
    switch (command.type) {
      case "terminal.state":
        follow(page);
        return terminals.follow(page, viewerFor(page).send);
      case "terminal.folder":
        return terminals.folderOf(command);
      case "terminal.start-shell":
        return terminals.startShell(command, viewerFor(page));
      case "terminal.run":
        return terminals.run(command);
      case "terminal.restart":
        return terminals.restart(command.tabId, command.answer);
      case "terminal.stop":
        return terminals.stop(command.tabId).then(() => null);
      case "terminal.close":
        return terminals.closeTab(command.tabId, command.isConfirmed);
      case "terminal.order":
        terminals.order(command, command.tabIds);
        return null;
      case "terminal.show":
        terminals.show(command.tabId, command.viewId, command, viewerFor(page));
        return null;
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
      case "terminal.commands":
        return terminals.listCommands(command);
      case "terminal.saved-command":
        return terminals.getCommand(command, command.commandId);
      case "terminal.save-command":
        return terminals.saveCommand(command, command.commandId, command.draft);
      case "terminal.delete-command":
        return terminals.deleteCommand(command, command.commandId).then(() => null);
      case "terminal.scripts":
        return terminals.getScripts(command);
      case "open-in.list":
        return apps?.list() ?? [];
      case "open-in.launch":
        return apps?.open(command.discussionId, command.destination) ?? { status: "failed", message: "Octave cannot open other apps here." };
    }
  };

  ipcMain.handle(terminalChannels.command, (event, input: unknown) => {
    if (!isTrusted(event)) throw new Error("This page may not use the terminal");
    return handle(parseTerminalCommand(input), event.sender);
  });
  return () => ipcMain.removeHandler(terminalChannels.command);
}
