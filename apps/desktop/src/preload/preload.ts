import { contextBridge, ipcRenderer } from "electron";
import { channels, type Command, type CommandResults, type OctaveBridge, type WorkspaceEvent } from "@octave/contracts";

function send<Type extends Command["type"]>(command: Extract<Command, { type: Type }>): Promise<CommandResults[Type]> {
  return ipcRenderer.invoke(channels.command, command);
}

function listen<Value>(channel: string, listener: (value: Value) => void) {
  // The Electron event object stays here. It would give the page access to the sender.
  const receive = (_event: unknown, value: Value) => listener(value);
  ipcRenderer.on(channel, receive);
  return () => void ipcRenderer.off(channel, receive);
}

const bridge: OctaveBridge = {
  getInstance: () => send({ type: "instance.summary" }),
  getWorkspace: () => send({ type: "workspace.get" }),
  saveDraft: (discussionId, text) => send({ type: "draft.save", discussionId, text }),
  submitMessage: (discussionId, submissionId, text) => send({ type: "message.submit", discussionId, submissionId, text }),
  answerRequest: (runId, requestId, decision) => send({ type: "request.answer", runId, requestId, decision }),
  saveSidebarWidth: (width) => send({ type: "sidebar.resize", width }),
  reportReady: () => send({ type: "window.ready" }),
  onWorkspaceEvent: (listener) => listen<WorkspaceEvent>(channels.workspaceEvent, listener),
  onCoreStopped: (listener) => listen<void>(channels.coreStopped, listener),
};

contextBridge.exposeInMainWorld("octave", bridge);
