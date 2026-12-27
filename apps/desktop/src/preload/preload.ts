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
  notifications: (settings) => ipcRenderer.invoke(channels.notifications, settings),
  onNotification: (listener) => listen<string>(channels.notificationClicked, listener),
  getInstance: () => send({ type: "instance.summary" }),
  storage: clean => clean ? send({ type: "storage.cleanup" }) : send({ type: "storage.inspect" }),
  getWorkspace: () => send({ type: "workspace.get" }),
  saveDraft: (discussionId, text) => send({ type: "draft.save", discussionId, text }),
  submitMessage: (discussionId, submissionId, text, selection, draft) => send({ type: "message.submit", discussionId, submissionId, text, selection, ...(draft && { draft }) }),
  steerRun: (discussionId, runId, submissionId, text, draft) => send({ type: "message.steer", discussionId, runId, submissionId, text, draft }),
  resolveSteer: (steerId, choice) => send({ type: "steer.resolve", steerId, choice }),
  resendSteer: (steerId, selection) => send({ type: "steer.resend", steerId, selection }),
  cancelRun: (runId) => send({ type: "run.cancel", runId }),
  refreshCatalog: () => send({ type: "catalog.refresh" }),
  answerRequest: (runId, requestId, decision) => send({ type: "request.answer", runId, requestId, decision }),
  saveSidebarOrder: (projectId, discussionIds) => send({ type: "sidebar.order", projectId, discussionIds }),
  saveSidebarWidth: (width) => send({ type: "sidebar.resize", width }),
  getHistory: (discussionId, before) => send({ type: "history.get", discussionId, before }),
  getUsage: (runId) => send({ type: "usage.get", runId }),
  createProject: ({ id: projectId, name, color, agentOverride }, discussionId) => send({ type: "project.create", projectId, discussionId, name, color, agentOverride }),
  setProjectPermissions: (projectId, auto, runId) => send({ type: "project.permissions", projectId, auto, ...(runId !== undefined && { runId }) }),
  updateProject: ({ id: projectId, name, color, agentOverride }) => send({ type: "project.update", projectId, name, color, agentOverride }),
  createDiscussion: (discussionId, projectId, title) => send({ type: "discussion.create", discussionId, projectId, ...(title !== undefined && { title }) }),
  renameDiscussion: (discussionId, title) => send({ type: "discussion.rename", discussionId, title }),
  closeDiscussion: (discussionId, childIds) => send({ type: "discussion.close", discussionId, ...(childIds && { childIds }) }),
  reopenDiscussion: (discussionId) => send({ type: "discussion.reopen", discussionId }),
  linkDiscussion: (discussionId, projectIds, researchProjectIds = []) => send({ type: "discussion.link", discussionId, projectIds, researchProjectIds }),
  chooseAgent: (discussionId, agent) => send({ type: "discussion.choose-agent", discussionId, agent }),
  saveDefaultAgent: (agent) => send({ type: "default-agent.save", agent }),
  saveDecision: (decision) => send({ type: "decision.save", decision }),
  saveComment: (comment) => send({ type: "comment.save", comment }),
  removeComment: (discussionId, commentId) => send({ type: "comment.remove", discussionId, commentId }),
  saveBrief: (discussionId, brief) => send({ type: "brief.save", discussionId, brief }),
  briefs: {
    inspect: (discussionId, selection, { excludedDecisionIds, includedNoteIds }) => send({ type: "brief.inspect", discussionId, selection, excludedDecisionIds, includedNoteIds }),
    draft: (discussionId, draftId, selection, brief) => send({ type: "brief.draft", discussionId, draftId, selection, brief }),
    cancelDraft: (draftId) => send({ type: "brief.cancel-draft", draftId }),
    choose: (draftId, section, choice, brief) => send({ type: "brief.choose", draftId, section, choice, brief }),
    approve: (discussionId, revisionId, brief, markdown) => send({ type: "brief.approve", discussionId, revisionId, brief, markdown }),
    bundle: (revisionId) => send({ type: "brief.bundle", revisionId }),
    changes: (updateId) => send({ type: "brief.changes", updateId }),
    exportFolder: (revisionId, design) => send({ type: "brief.export-folder", revisionId, design }),
  },
  ideas: {
    save: (ideaId, projectId, text, source) => send({ type: "idea.save", ideaId, projectId, text, source }),
    remove: (ideaId) => send({ type: "idea.remove", ideaId }),
    restore: (ideaId) => send({ type: "idea.restore", ideaId }),
    start: (discussionId, projectId, ideaIds) => send({ type: "idea.start", discussionId, projectId, ideaIds }),
    saveSuggestions: (projectId, items) => send({ type: "suggestion.save", projectId, items }),
    dismissSuggestion: (suggestionId) => send({ type: "suggestion.dismiss", suggestionId }),
    restoreSuggestion: (suggestionId) => send({ type: "suggestion.restore", suggestionId }),
    savePaneWidth: (width) => send({ type: "ideas.resize", width }),
  },
  designs: {
    add: (design) => send({ type: "design.add", ...design }),
    branch: (revisionId, fromId) => send({ type: "design.branch", revisionId, fromId }),
    approve: (approvalId, revisionId) => send({ type: "design.approve", approvalId, revisionId }),
    get: (revisionId) => send({ type: "design.get", revisionId }),
    exportHtml: (fileName, html) => send({ type: "design.export", fileName, html }),
    savePaneWidth: (width) => send({ type: "studio.resize", width }),
  },
  review: {
    chooseRepository: () => send({ type: "repository.choose" }),
    saveRepositories: (projectId, paths) => send({ type: "repositories.save", projectId, paths }),
    get: (discussionId) => send({ type: "review.get", discussionId }),
    choose: (discussionId, repositoryId, view, path) => send({ type: "review.choose", discussionId, repositoryId, view, path }),
    preview: (discussionId, path, entryId) => send({ type: "review.preview", discussionId, path, ...(entryId && { entryId }) }),
    generated: (discussionId) => send({ type: "review.generated", discussionId }),
    getFiles: (discussionId, repositoryId) => send({ type: "review.files", discussionId, repositoryId }),
    getFile: (discussionId, repositoryId, path) => send({ type: "review.file", discussionId, repositoryId, path }),
    checkComments: (discussionId) => send({ type: "review.check", discussionId }),
    markViewed: (discussionId, repositoryId, path, version, isViewed) => send({ type: "review.mark-viewed", discussionId, repositoryId, path, version, isViewed }),
    saveTreeWidth: (width) => send({ type: "review.resize", width }),
    saveComment: (comment, recoveryId) => send({ type: "code-comment.save", comment, ...(recoveryId !== undefined && { recoveryId }) }),
    removeComment: (discussionId, commentId) => send({ type: "code-comment.remove", discussionId, commentId }),
  },
  memory: {
    saveSettings: (settings) => send({ type: "memory.save-settings", settings }),
    getUsage: () => send({ type: "memory.usage" }),
    preview: (discussionId, text, agent) => send({ type: "memory.preview", discussionId, text, agent }),
    getSource: (discussionId, ref) => send({ type: "memory.source", discussionId, ref }),
    edit: (discussionId, version, ref, edit) => send({ type: "memory.edit", discussionId, version, ref, edit }),
    getPast: (discussionId, runId) => send({ type: "memory.past", discussionId, runId }),
  },
  implementations: {
    look: (repositoryId) => send({ type: "implementation.look", repositoryId }),
    launch: (request) => send({ type: "implementation.launch", ...request }),
    decide: (implementationId, choice) => send({ type: "implementation.decide", implementationId, choice }),
    drop: (implementationId, isDropped) => send({ type: "implementation.drop", implementationId, isDropped }),
  },
  completion: {
    saveDelivery: (repositoryId, delivery) => send({ type: "delivery.save", repositoryId, delivery }),
    chooseMode: (discussionId, mode) => send({ type: "completion.choose-mode", discussionId, mode }),
    chooseTarget: (discussionId, targetRef) => send({ type: "completion.choose-target", discussionId, targetRef }),
    look: (discussionId) => send({ type: "completion.look", discussionId }),
    getFiles: (discussionId) => send({ type: "completion.files", discussionId }),
    getFile: (discussionId, path) => send({ type: "completion.file", discussionId, path }),
    merge: (discussionId, operationId, token, cleanup) => send({ type: "completion.merge", discussionId, operationId, token, ...cleanup }),
    check: (discussionId) => send({ type: "completion.check", discussionId }),
    discard: (discussionId) => send({ type: "completion.discard", discussionId }),
    cleanUp: (discussionId, ignoredVersion) => send({ type: "completion.clean-up", discussionId, ignoredVersion }),
    keep: (discussionId) => send({ type: "completion.keep", discussionId }),
    askCommit: (discussionId, submissionId, version) => send({ type: "completion.ask-commit", discussionId, submissionId, version }),
    askResolution: (discussionId, submissionId, version) => send({ type: "completion.ask-resolution", discussionId, submissionId, version }),
  },
  saveAttachment: (name, bytes) => send({ type: "attachment.save", name, bytes }),
  copyText: (text) => send({ type: "text.copy", text }),
  openLink: (address) => send({ type: "link.open", address }),
  exportImage: (fileName, data) => send({ type: "image.export", fileName, data }),
  exportBrief: (fileName, text) => send({ type: "brief.export", fileName, text }),
  reportReady: () => send({ type: "window.ready" }),
  onWorkspaceEvent: (listener) => listen<WorkspaceEvent>(channels.workspaceEvent, listener),
  onCoreStopped: (listener) => listen<void>(channels.coreStopped, listener),
};

contextBridge.exposeInMainWorld("octave", bridge);
