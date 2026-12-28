import { upsert } from "./upsert.ts";
import { applyIdeasChange, type IdeasPlace } from "./ideas/ideas-state.ts";
import { applyBriefChange } from "./handoff/brief-state.ts";
import { applyDesignsChange } from "./studio/studio-state.ts";
import { returnToDraft, type Brief, type HistoryPage, type WorkspaceEvent, type WorkspaceSnapshot } from "@octave/contracts";

export type ProjectPlace = { projectId: string; tab: "Settings" | "Knowledge" | "History" };

export interface WorkspaceState {
  workspace: WorkspaceSnapshot | undefined;
  selectedId: string | undefined;
  /** Selected before its event arrived. The answer to a command can overtake the events it caused. */
  awaitedId: string | undefined;
  /** The project page or Ideas can temporarily replace the selected discussion. */
  projectAt: ProjectPlace | undefined;
  ideasAt: IdeasPlace | undefined;
  /** Discussions with replies that arrived while another one was open. */
  unread: ReadonlySet<string>;
  /** Set when an event is missing. The next snapshot repairs it. */
  isStale: boolean;
  /** Counts changes of project knowledge. The window keeps none of it, so whoever shows some asks again. */
  memoryVersion: number;
  coreStopped: boolean;
}

export type Action =
  | { type: "loaded"; workspace: WorkspaceSnapshot }
  | { type: "event"; event: WorkspaceEvent }
  | { type: "selected"; discussionId: string }
  | { type: "project-opened"; place: ProjectPlace }
  | { type: "ideas-opened"; place: IdeasPlace }
  | { type: "ideas-closed" }
  | { type: "draft"; discussionId: string; text: string }
  /** The core has this text now. Anything newer stays. */
  | { type: "draft-sent"; discussionId: string; text: string }
  | { type: "brief"; discussionId: string; brief: Brief }
  | { type: "history"; discussionId: string; page: HistoryPage }
  | { type: "core-stopped" };

export const initialState: WorkspaceState = { workspace: undefined, selectedId: undefined, awaitedId: undefined, ideasAt: undefined, projectAt: undefined, unread: new Set(), isStale: false, memoryVersion: 0, coreStopped: false };

export function reduce(state: WorkspaceState, action: Action): WorkspaceState {
  switch (action.type) {
    case "loaded": {
      // Text on screen is newer than a snapshot that repairs a gap.
      const workspace = { ...action.workspace, drafts: { ...action.workspace.drafts, ...state.workspace?.drafts, ...returnedDrafts(state.workspace, action.workspace) }, briefs: newestBriefs(state.workspace?.briefs, action.workspace.briefs) };
      return { ...state, workspace, isStale: false, memoryVersion: state.memoryVersion + 1, selectedId: openDiscussion(workspace, state.selectedId) };
    }
    case "selected": {
      const unread = new Set(state.unread);
      unread.delete(action.discussionId);
      if (!isOpen(state.workspace, action.discussionId)) return { ...state, awaitedId: action.discussionId };
      return { ...state, selectedId: action.discussionId, awaitedId: undefined, ideasAt: undefined, projectAt: undefined, unread };
    }
    case "project-opened":
      return { ...state, projectAt: action.place, ideasAt: undefined, awaitedId: undefined };
    case "ideas-opened":
      return { ...state, projectAt: undefined, ideasAt: action.place, awaitedId: undefined };
    case "ideas-closed": {
      const unread = new Set(state.unread);
      if (state.selectedId !== undefined) unread.delete(state.selectedId);
      return { ...state, ideasAt: undefined, projectAt: undefined, unread };
    }
    case "draft": {
      if (!state.workspace) return state;
      const drafts = { ...state.workspace.drafts, [action.discussionId]: action.text };
      return { ...state, workspace: { ...state.workspace, drafts } };
    }
    case "draft-sent": {
      if (state.workspace?.drafts[action.discussionId] !== action.text) return state;
      return { ...state, workspace: { ...state.workspace, drafts: { ...state.workspace.drafts, [action.discussionId]: "" } } };
    }
    case "brief": {
      // The agent can have changed it while the answer to a save was on its way.
      if (!state.workspace || action.brief.agentVersion < (state.workspace.briefs[action.discussionId]?.agentVersion ?? 0)) return state;
      return { ...state, workspace: { ...state.workspace, briefs: { ...state.workspace.briefs, [action.discussionId]: action.brief } } };
    }
    case "history": {
      const { workspace } = state;
      if (!workspace) return state;
      const { discussionId, page } = action;
      return {
        ...state,
        workspace: {
          ...workspace,
          runs: prepend(page.runs, workspace.runs),
          entries: prepend(page.entries, workspace.entries),
          requests: prepend(page.requests, workspace.requests),
          older: { ...workspace.older, [discussionId]: page.older },
        },
      };
    }
    case "core-stopped":
      return { ...state, coreStopped: true };
    case "event": {
      const { workspace } = state;
      if (!workspace || action.event.sequence <= workspace.sequence) return state;
      if (action.event.sequence !== workspace.sequence + 1) return { ...state, isStale: true };
      const next = applyEvent(workspace, action.event);
      const hasArrived = isOpen(next, state.awaitedId);
      return { ...state, workspace: next, memoryVersion: state.memoryVersion + (action.event.type === "memory.changed" || action.event.type === "memory-settings.changed" ? 1 : 0), selectedId: hasArrived ? state.awaitedId : openDiscussion(next, state.selectedId), awaitedId: hasArrived ? undefined : state.awaitedId, projectAt: hasArrived ? undefined : state.projectAt, ideasAt: hasArrived ? undefined : state.ideasAt, unread: markUnread(state, action.event) };
    }
  }
}

/** Only the core puts a message back into a draft. When its event got lost, the card is gone and the core's draft ends with the one on screen. */
function returnedDrafts(shown: WorkspaceSnapshot | undefined, saved: WorkspaceSnapshot) {
  const gone = shown?.steers.filter(({ id }) => !saved.steers.some((steer) => steer.id === id)) ?? [];
  return Object.fromEntries(
    gone.flatMap(({ discussionId }) => {
      const [before, after] = [shown?.drafts[discussionId] ?? "", saved.drafts[discussionId] ?? ""];
      return after !== "" && (before.trim() === "" || after.endsWith(`\n\n${before}`)) ? [[discussionId, after]] : [];
    }),
  );
}

/** What is on screen is newer than a snapshot, unless the agent changed the brief since. */
function newestBriefs(shown: WorkspaceSnapshot["briefs"] = {}, saved: WorkspaceSnapshot["briefs"]) {
  const newer = Object.entries(shown).filter(([id, brief]) => brief.agentVersion >= (saved[id]?.agentVersion ?? 0));
  return { ...saved, ...Object.fromEntries(newer) };
}

function applyEvent(workspace: WorkspaceSnapshot, event: WorkspaceEvent): WorkspaceSnapshot {
  const next = { ...workspace, sequence: event.sequence };
  switch (event.type) {
    case "entry.added":
      return { ...next, entries: [...workspace.entries, event.entry] };
    case "entry.appended":
      return { ...next, entries: workspace.entries.map((entry) => (entry.id === event.entryId ? { ...entry, text: entry.text + event.text } : entry)) };
    case "run.changed":
      return { ...next, runs: upsert(workspace.runs, event.run) };
    case "request.changed":
      return { ...next, requests: upsert(workspace.requests, event.request) };
    case "catalog.changed":
      return { ...next, catalog: event.catalog };
    case "project.changed":
      return { ...next, projects: upsert(workspace.projects, event.project) };
    case "discussion.changed": {
      const isNew = !workspace.discussions.some(({ id }) => id === event.discussion.id);
      const discussions = isNew && event.placement === "first" ? [event.discussion, ...workspace.discussions] : upsert(workspace.discussions, event.discussion);
      return { ...next, discussions, ...(isNew && { older: { ...workspace.older, [event.discussion.id]: null } }) };
    }
    case "decision.changed":
      return { ...next, decisions: upsert(workspace.decisions, event.decision) };
    case "comment.changed":
      return { ...next, comments: upsert(workspace.comments, event.comment) };
    case "comments.removed":
      return { ...next, comments: workspace.comments.filter(({ id }) => !event.commentIds.includes(id)), codeComments: workspace.codeComments.filter(({ id }) => !event.commentIds.includes(id)), designComments: workspace.designComments.filter(({ id }) => !event.commentIds.includes(id)) };
    case "design-comment.changed":
      return { ...next, designComments: upsert(workspace.designComments, event.comment) };
    case "code-comment.changed":
      return { ...next, codeComments: upsert(workspace.codeComments, event.comment) };
    case "repositories.changed":
      return { ...next, repositories: [...workspace.repositories.filter(({ projectId }) => projectId !== event.projectId), ...event.repositories] };
    case "implementation.changed":
      return { ...next, implementations: upsert(workspace.implementations, event.implementation) };
    case "steer.changed":
      return { ...next, steers: upsert(workspace.steers, event.steer) };
    case "steer.removed":
      return { ...next, steers: workspace.steers.filter(({ id }) => id !== event.steerId) };
    case "draft.returned":
      return { ...next, drafts: { ...workspace.drafts, [event.discussionId]: returnToDraft(event.text, workspace.drafts[event.discussionId] ?? "") } };
    case "quota.changed":
      return { ...next, quotas: [...workspace.quotas.filter(({ backendId }) => backendId !== event.quota.backendId), event.quota] };
    case "memory.changed":
      return next;
    case "memory-settings.changed":
      return { ...next, memorySettings: event.settings };
    case "default-agent.changed":
      return { ...next, defaultAgent: event.defaultAgent };
    case "pinned-models.changed":
      return { ...next, pinnedModels: event.pinnedModels };
    case "idea.changed":
    case "ideas.linked":
    case "suggestion.changed":
      return { ...next, ideas: applyIdeasChange(workspace.ideas, event) };
    case "brief.draft-changed":
    case "brief.approved":
      return { ...next, briefWork: applyBriefChange(workspace.briefWork, event) };
    case "brief.changed":
      return { ...next, briefWork: applyBriefChange(workspace.briefWork, event), ...(event.brief && { briefs: { ...workspace.briefs, [event.update.discussionId]: event.brief } }) };
    case "design.synced":
    case "design.added":
    case "design.approved":
      return { ...next, designs: applyDesignsChange(workspace.designs, event) };
  }
}

function isOpen(workspace: WorkspaceSnapshot | undefined, discussionId: string | undefined) {
  return workspace?.discussions.some(({ id, closedAt }) => id === discussionId && closedAt === null) === true;
}

/** Keeps the selection while it is open. After a close, a neighbour in the same project comes next. */
function openDiscussion({ discussions }: WorkspaceSnapshot, selectedId: string | undefined) {
  const selected = discussions.find(({ id }) => id === selectedId);
  if (selected?.closedAt === null) return selectedId;
  const open = discussions.filter(({ closedAt }) => closedAt === null);
  return (open.find(({ homeProjectId }) => homeProjectId === selected?.homeProjectId) ?? open[0])?.id;
}

/** What the window already has is newer than the page. */
function prepend<Item extends { id: string }>(page: Item[], items: Item[]) {
  const known = new Set(items.map(({ id }) => id));
  return [...page.filter(({ id }) => !known.has(id)), ...items];
}

function markUnread({ unread, selectedId, ideasAt, projectAt }: WorkspaceState, event: WorkspaceEvent) {
  // A message that did not arrive needs the person as much as a reply does.
  const isBack = event.type === "steer.changed" && event.steer.status !== "pending";
  const discussionId = event.type === "entry.appended" ? event.discussionId : event.type === "entry.added" ? event.entry.discussionId : isBack ? event.steer.discussionId : undefined;
  return discussionId === undefined || (discussionId === selectedId && !ideasAt && !projectAt) || unread.has(discussionId) ? unread : new Set(unread).add(discussionId);
}
