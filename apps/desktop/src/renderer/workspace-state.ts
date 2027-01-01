import { addEntries, appendText, type Transcripts } from "./conversation/entries.ts";
import { inOrder } from "./in-order.ts";
import { upsert } from "./upsert.ts";
import { applyIdeasChange, type IdeasPlace } from "./ideas/ideas-state.ts";
import { applyBriefChange } from "./handoff/brief-state.ts";
import { applyDesignsChange } from "./studio/studio-state.ts";
import { returnToDraft, type Brief, type FilePanePart, type HistoryPage, type WorkspaceEvent, type WorkspaceSnapshot } from "@octave/contracts";

export type ProjectPlace = { projectId: string; tab: "Settings" | "Knowledge" | "History" | "Git"; /** On the Knowledge tab. Missing for the rules. */ topic?: string };

export type WorkspaceData = Omit<WorkspaceSnapshot, "entries" | "runs" | "requests" | "drafts" | "sequence">;

export interface WorkspaceState {
  workspace: WorkspaceData | undefined;
  sequence: number;
  transcripts: Transcripts;
  /** By place, and only those in use or not saved yet. One that is missing here can still be on disk. */
  drafts: Readonly<Record<string, string>>;
  /** Not saved, or not loaded. */
  failedDrafts: ReadonlySet<string>;
  /** Session notes left unsaved in a closed editor. Reloading the window clears them. */
  noteDrafts: Readonly<Record<string, string>>;
  /** Quick replies chosen for the next message, by discussion. They stay when another message goes first. Reloading the window clears them. */
  selectedReplies: Readonly<Record<string, readonly string[]>>;
  runs: WorkspaceSnapshot["runs"];
  requests: WorkspaceSnapshot["requests"];
  selectedId: string | undefined;
  tabs?: Record<string, string>;
  /** Selected before its event arrived. The answer to a command can overtake the events it caused. */
  awaitedId: string | undefined;
  /** The project page or Ideas can temporarily replace the selected discussion. */
  projectAt: ProjectPlace | undefined;
  ideasAt: IdeasPlace | undefined;
  /** Set while the New project page covers whichever of the above was there, and counts how often it was asked for. Closing it uncovers that work. */
  newProjectVisit: number | undefined;
  /** Discussions with replies that arrived while another one was open. */
  unread: ReadonlySet<string>;
  /** Set when an event is missing. The next snapshot repairs it. */
  isStale: boolean;
  /** Counts changes of project knowledge. The window keeps none of it, so whoever shows some asks again. */
  memoryVersion: number;
  /** Changes when an agent says what its session has. */
  inventoryVersion: number;
  coreStopped: boolean;
}

export type Action =
  | { type: "loaded"; workspace: WorkspaceSnapshot; saved?: { mainId: string; threadId: string } | undefined }
  | { type: "event"; event: WorkspaceEvent }
  | { type: "thread"; mainId: string; id: string }
  | { type: "selected"; discussionId: string }
  | { type: "project-opened"; place: ProjectPlace }
  | { type: "commit-details-resized"; width: number }
  | { type: "file-pane-resized"; part: FilePanePart; width: number }
  | { type: "ideas-opened"; place: IdeasPlace }
  | { type: "ideas-closed" }
  | { type: "new-project-opened" }
  | { type: "new-project-closed" }
  | { type: "draft"; id: string; text: string }
  | { type: "draft-failed"; id: string }
  | { type: "draft-released"; id: string }
  | { type: "replies-selected"; discussionId: string; labels: readonly string[] }
  | { type: "note-draft"; discussionId: string; text: string }
  /** Saved or given up. With a text, anything newer stays. */
  | { type: "note-draft-done"; discussionId: string; text?: string }
  | { type: "brief"; discussionId: string; brief: Brief }
  | { type: "history"; discussionId: string; before: number | null; page: HistoryPage }
  /** Its saved messages are damaged. */
  | { type: "history-unreadable"; discussionId: string }
  | { type: "core-stopped" };

export const initialState: WorkspaceState = { sequence: 0, transcripts: new Map(), drafts: {}, failedDrafts: new Set(), noteDrafts: {}, selectedReplies: {}, runs: [], requests: [], workspace: undefined, selectedId: undefined, awaitedId: undefined, ideasAt: undefined, projectAt: undefined, newProjectVisit: undefined, unread: new Set(), isStale: false, memoryVersion: 0, inventoryVersion: 0, coreStopped: false };

/** The selected discussion is on screen, not covered by a page. */
export const showsDiscussion = ({ projectAt, ideasAt, newProjectVisit }: WorkspaceState) => !projectAt && !ideasAt && newProjectVisit === undefined;

export function activeThread({ selectedId, tabs, workspace }: {
  selectedId: string | undefined;
  tabs?: WorkspaceState["tabs"];
  workspace: Pick<WorkspaceData, "discussions"> | undefined;
}) {
  const tab = selectedId && tabs?.[selectedId];
  if (!tab || tab === selectedId) return undefined;
  return workspace?.discussions.find(d => d.id === tab && d.focus?.mainId === selectedId && !d.closedAt);
}

export function visibleThread(state: WorkspaceState) {
  return activeThread(state)?.id ?? state.selectedId;
}

/** Whatever is on screen counts as read. */
function readSelected(state: WorkspaceState): WorkspaceState {
  const visible = visibleThread(state);
  if (visible === undefined || !showsDiscussion(state) || !state.unread.has(visible)) return state;
  const unread = new Set(state.unread);
  unread.delete(visible);
  return { ...state, unread };
}

export function reduce(state: WorkspaceState, action: Action): WorkspaceState {
  switch (action.type) {
    case "loaded": {
      // Text on screen is newer than a snapshot that repairs a gap.
      const { entries, sequence, runs, requests, drafts: _, ...data } = action.workspace;
      const drafts = { ...state.drafts, ...returnedDrafts(state, action.workspace) };
      const workspace = { ...data, briefs: newestBriefs(state.workspace?.briefs, data.briefs) };
      const unread = new Set(state.unread);
      // A snapshot can include all the buffered text, leaving no event to set the unread badge.
      if (state.workspace) {
        for (const entry of entries) {
          const id = entry.discussionId;
          if (state.workspace.older[id] === undefined || (id === visibleThread(state) && showsDiscussion(state))) continue;
          if (entry.role === "agent" && state.transcripts.get(id)?.byId.get(entry.id)?.text !== entry.text) unread.add(id);
        }
      }
      const saved = state.workspace ? undefined : action.saved;
      const selectedId = openDiscussion(workspace, saved?.mainId ?? state.selectedId);
      const loaded = {
        ...state, unread, sequence, transcripts: addEntries(new Map(), entries), drafts, runs, requests, workspace,
        isStale: false, memoryVersion: state.memoryVersion + 1, inventoryVersion: state.inventoryVersion + 1, selectedId,
      };
      if (saved && selectedId === saved.mainId) {
        const tabs = { [selectedId]: saved.threadId };
        if (activeThread({ ...loaded, tabs })) loaded.tabs = tabs;
      }
      // A missed creation event can be the one that would have completed navigation.
      if (state.awaitedId && isOpen(workspace, state.awaitedId)) return reduce(loaded, { type: "selected", discussionId: state.awaitedId });
      return loaded;
    }
    case "thread": {
      const unread = new Set(state.unread);
      unread.delete(action.id);
      return { ...state, unread, tabs: { ...state.tabs, [action.mainId]: action.id } };
    }
    case "selected": {
      const unread = new Set(state.unread);
      unread.delete(visibleThread({ ...state, selectedId: action.discussionId })!);
      if (!isOpen(state.workspace, action.discussionId)) return { ...state, awaitedId: action.discussionId };
      return { ...state, selectedId: action.discussionId, awaitedId: undefined, ideasAt: undefined, projectAt: undefined, newProjectVisit: undefined, unread };
    }
    case "project-opened":
      return { ...state, projectAt: action.place, ideasAt: undefined, newProjectVisit: undefined, awaitedId: undefined };
    case "commit-details-resized":
      // The page of each project starts anew, and the next one begins with this width.
      return state.workspace ? { ...state, workspace: { ...state.workspace, commitDetailsWidth: action.width } } : state;
    case "file-pane-resized":
      return state.workspace ? { ...state, workspace: { ...state.workspace, filePaneWidths: { ...state.workspace.filePaneWidths, [action.part]: action.width } } } : state;
    case "ideas-opened":
      return { ...state, projectAt: undefined, ideasAt: action.place, newProjectVisit: undefined, awaitedId: undefined };
    case "ideas-closed":
      return readSelected({ ...state, ideasAt: undefined, projectAt: undefined });
    case "new-project-opened":
      return { ...state, newProjectVisit: (state.newProjectVisit ?? 0) + 1, awaitedId: undefined };
    case "new-project-closed":
      return readSelected({ ...state, newProjectVisit: undefined });
    case "draft-failed":
      return { ...state, failedDrafts: new Set(state.failedDrafts).add(action.id) };
    case "draft":
    case "draft-released": {
      const { [action.id]: _, ...others } = state.drafts;
      const drafts = action.type === "draft" ? { ...others, [action.id]: action.text } : others;
      if (!state.failedDrafts.has(action.id)) return { ...state, drafts };
      const failedDrafts = new Set(state.failedDrafts);
      failedDrafts.delete(action.id);
      return { ...state, drafts, failedDrafts };
    }
    case "replies-selected": {
      const { [action.discussionId]: _, ...others } = state.selectedReplies;
      return { ...state, selectedReplies: action.labels.length ? { ...others, [action.discussionId]: action.labels } : others };
    }
    case "note-draft":
      return { ...state, noteDrafts: { ...state.noteDrafts, [action.discussionId]: action.text } };
    case "note-draft-done": {
      const { [action.discussionId]: draft, ...noteDrafts } = state.noteDrafts;
      if (draft === undefined || (action.text !== undefined && action.text !== draft)) return state;
      return { ...state, noteDrafts };
    }
    case "brief": {
      // The agent can have changed it while the answer to a save was on its way.
      if (!state.workspace || action.brief.agentVersion < (state.workspace.briefs[action.discussionId]?.agentVersion ?? 0)) return state;
      return { ...state, workspace: { ...state.workspace, briefs: { ...state.workspace.briefs, [action.discussionId]: action.brief } } };
    }
    case "history": {
      const { workspace } = state;
      if (!workspace) return state;
      const { discussionId, before, page } = action;
      // A repair may have replaced several pages with just the most recent one.
      // Only a page adjacent to the current cursor can advance it. Reopening starts without a cursor.
      if (workspace.older[discussionId] !== (before ?? undefined)) return state;
      return {
        ...state,
        runs: prepend(page.runs, state.runs),
        transcripts: addEntries(state.transcripts, page.entries, true),
        requests: prepend(page.requests, state.requests),
        workspace: {
          ...workspace,
          older: { ...workspace.older, [discussionId]: page.older },
        },
      };
    }
    case "history-unreadable": {
      const { workspace } = state;
      if (!workspace || workspace.unreadable?.includes(action.discussionId)) return state;
      return { ...state, workspace: { ...workspace, unreadable: [...(workspace.unreadable ?? []), action.discussionId] } };
    }
    case "core-stopped":
      return { ...state, coreStopped: true };
    case "event": {
      const { workspace } = state;
      if (!workspace || action.event.sequence <= state.sequence) return state;
      if (action.event.sequence !== state.sequence + 1) return { ...state, isStale: true };
      const { event } = action;
      const advanced = { ...state, sequence: event.sequence, unread: markUnread(state, event) };
      switch (event.type) {
        case "entry.added":
          return { ...advanced, transcripts: addEntries(state.transcripts, [event.entry]) };
        case "entry.appended":
          return { ...advanced, transcripts: appendText(state.transcripts, event.discussionId, event.entryId, event.text) };
        case "run.changed":
          return { ...advanced, runs: upsert(state.runs, event.run) };
        case "request.changed":
          return { ...advanced, requests: upsert(state.requests, event.request) };
        case "draft.returned": {
          // Without a copy here, the next one comes from the core, which has joined them already.
          const shown = state.drafts[event.discussionId];
          return shown === undefined ? advanced : { ...advanced, drafts: { ...state.drafts, [event.discussionId]: returnToDraft(event.text, shown) } };
        }
      }
      const next = applyEvent(workspace, event);
      const hasArrived = isOpen(next, state.awaitedId);
      return { ...advanced, workspace: next, memoryVersion: state.memoryVersion + (action.event.type === "memory.changed" || action.event.type === "memory-settings.changed" ? 1 : 0), inventoryVersion: state.inventoryVersion + (action.event.type === "inventory.changed" ? 1 : 0), selectedId: hasArrived ? state.awaitedId : openDiscussion(next, state.selectedId), awaitedId: hasArrived ? undefined : state.awaitedId, projectAt: hasArrived ? undefined : state.projectAt, ideasAt: hasArrived ? undefined : state.ideasAt, newProjectVisit: hasArrived ? undefined : state.newProjectVisit };
    }
  }
}

/** Only the core puts a message back into a draft. When its event got lost, the card is gone and the core's draft ends with the one on screen. */
function returnedDrafts(shown: WorkspaceState, saved: WorkspaceSnapshot) {
  const gone = shown.workspace?.steers.filter(({ id }) => !saved.steers.some((steer) => steer.id === id)) ?? [];
  return Object.fromEntries(
    gone.flatMap(({ discussionId }) => {
      const [before, after] = [shown.drafts[discussionId], saved.drafts[discussionId] ?? ""];
      return before !== undefined && after !== "" && (before.trim() === "" || after.endsWith(`\n\n${before}`)) ? [[discussionId, after]] : [];
    }),
  );
}

/** What is on screen is newer than a snapshot, unless the agent changed the brief since. */
function newestBriefs(shown: WorkspaceSnapshot["briefs"] = {}, saved: WorkspaceSnapshot["briefs"]) {
  const newer = Object.entries(shown).filter(([id, brief]) => brief.agentVersion >= (saved[id]?.agentVersion ?? 0));
  return { ...saved, ...Object.fromEntries(newer) };
}

function applyEvent(next: WorkspaceData, event: Exclude<WorkspaceEvent, { type: "entry.added" | "entry.appended" | "run.changed" | "request.changed" | "draft.returned" }>): WorkspaceData {
  switch (event.type) {
    case "catalog.changed":
      return { ...next, catalog: event.catalog };
    case "project.changed":
      return { ...next, projects: upsert(next.projects, event.project) };
    case "projects.ordered":
      return { ...next, projects: inOrder(next.projects, event.projectIds) };
    case "recent-sessions.changed":
      return { ...next, recentSessions: event.discussionIds };
    case "discussion.changed": {
      const isNew = !next.discussions.some(({ id }) => id === event.discussion.id);
      const discussions = isNew && event.placement === "first" ? [event.discussion, ...next.discussions] : upsert(next.discussions, event.discussion);
      return { ...next, discussions, ...(isNew && { older: { ...next.older, [event.discussion.id]: null } }) };
    }
    case "decision.changed":
      return { ...next, decisions: upsert(next.decisions, event.decision) };
    case "comment.changed":
      return { ...next, comments: upsert(next.comments, event.comment) };
    case "comments.removed":
      return { ...next, comments: next.comments.filter(({ id }) => !event.commentIds.includes(id)), codeComments: next.codeComments.filter(({ id }) => !event.commentIds.includes(id)), designComments: next.designComments.filter(({ id }) => !event.commentIds.includes(id)) };
    case "design-comment.changed":
      return { ...next, designComments: upsert(next.designComments, event.comment) };
    case "code-comment.changed":
      return { ...next, codeComments: upsert(next.codeComments, event.comment) };
    case "repositories.changed":
      return { ...next, repositories: [...next.repositories.filter(({ projectId }) => projectId !== event.projectId), ...event.repositories] };
    case "implementation.changed":
      return { ...next, implementations: upsert(next.implementations, event.implementation) };
    case "feature.changed":
      return { ...next, features: upsert(next.features, event.feature) };
    case "turns.changed":
      return { ...next, turns: [...next.turns.filter(({ discussionId }) => discussionId !== event.discussionId), ...event.turns] };
    case "steer.changed":
      return { ...next, steers: upsert(next.steers, event.steer) };
    case "steer.removed":
      return { ...next, steers: next.steers.filter(({ id }) => id !== event.steerId) };
    case "quota.changed":
      return { ...next, quotas: [...next.quotas.filter(({ backendId }) => backendId !== event.quota.backendId), event.quota] };
    case "memory.changed":
    case "inventory.changed":
      return next;
    case "memory-settings.changed":
      return { ...next, memorySettings: event.settings };
    case "cleanup-timing.changed":
      return { ...next, cleanupTiming: event.timing };
    case "cleanup-dropped.changed":
      return { ...next, cleansDropped: event.isIncluded };
    case "runner-preferences.changed":
      return { ...next, runnerPreferences: event.preferences };
    case "runners.changed":
      return { ...next, runners: event.runners };
    case "default-agent.changed":
      return { ...next, defaultAgent: event.defaultAgent };
    case "pinned-models.changed":
      return { ...next, pinnedModels: event.pinnedModels };
    case "phone-sizes.changed":
      return { ...next, phoneSizes: event.sizes };
    case "idea.changed":
    case "ideas.linked":
    case "suggestion.changed":
      return { ...next, ideas: applyIdeasChange(next.ideas, event) };
    case "brief.draft-changed":
    case "brief.approved":
      return { ...next, briefWork: applyBriefChange(next.briefWork, event) };
    case "brief.changed":
      return { ...next, briefWork: applyBriefChange(next.briefWork, event), ...(event.brief && { briefs: { ...next.briefs, [event.update.discussionId]: event.brief } }) };
    case "design.synced":
    case "design.added":
    case "design.approved":
      return { ...next, designs: applyDesignsChange(next.designs, event) };
  }
}

function isOpen(workspace: WorkspaceData | undefined, discussionId: string | undefined) {
  return workspace?.discussions.some(({ id, closedAt }) => id === discussionId && closedAt === null) === true;
}

/** Keeps the selection while it is open. After a close, a neighbour in the same project comes next. */
function openDiscussion({ discussions }: WorkspaceData, selectedId: string | undefined) {
  const selected = discussions.find(({ id, focus }) => id === selectedId && !focus);
  if (selected?.closedAt === null) return selectedId;
  const open = discussions.filter(({ closedAt, focus }) => !focus && closedAt === null);
  return (open.find(({ homeProjectId }) => homeProjectId === selected?.homeProjectId) ?? open[0])?.id;
}

/** What the window already has is newer than the page. */
function prepend<Item extends { id: string }>(page: Item[], items: Item[]) {
  const known = new Set(items.map(({ id }) => id));
  return [...page.filter(({ id }) => !known.has(id)), ...items];
}

function markUnread(state: WorkspaceState, event: WorkspaceEvent) {
  const { unread } = state;
  // A message that did not arrive needs the person as much as a reply does.
  const isBack = event.type === "steer.changed" && event.steer.status !== "pending" && (event.steer.status !== "queued" || event.steer.hold !== undefined);
  const discussionId = event.type === "entry.appended" ? event.discussionId : event.type === "entry.added" ? event.entry.discussionId : isBack ? event.steer.discussionId : undefined;
  const visible = visibleThread(state);
  return discussionId === undefined || (discussionId === visible && showsDiscussion(state)) || unread.has(discussionId) ? unread : new Set(unread).add(discussionId);
}
