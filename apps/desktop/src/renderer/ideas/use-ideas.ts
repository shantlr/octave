import { useWorkspaceStore } from "../workspace.ts";
import { resolveAgent, type IdeaSource, type IdeasResults } from "@octave/contracts";
import { useRef, useState } from "react";
import { sendDraft } from "../submissions.ts";
import type { DiscussionPanes } from "../panes.ts";
import type { WorkspaceState } from "../workspace-state.ts";
import { newId, type PageView } from "./page-view.ts";
import { filesSettled, listNames } from "./idea-files.ts";
import { ensureSaved, writtenNote } from "./written-notes.ts";

/** A passage to go to. The conversation takes it once. */
export interface SourceJump {
  source: IdeaSource;
}

/** What became of an idea, so it can be opened or taken back where it was written. */
export interface IdeaNotice {
  ideaId: string;
  projectId: string;
  /** `null` outside of discussions. */
  discussionId: string | null;
  /** Its words are still the draft of the project. */
  hasFailed: boolean;
}

interface IdeasOptions {
  panes: DiscussionPanes;
  onProblem: (problem: string) => void;
  onShow: (discussionId: string) => void;
  onReopen: (discussionId: string) => Promise<boolean>;
}

type StartRejection = Extract<IdeasResults["idea.start"], { status: "rejected" }>;
const refusals: Partial<Record<StartRejection["reason"], string>> = {
  "empty-idea": "One of these notes is empty. Write something in it, or leave it out.",
  "too-long": "These notes are too long for one message. Choose fewer.",
};

function refusalOf(answer: StartRejection) {
  if (answer.reason !== "missing-files") return refusals[answer.reason] ?? "No discussion was started. Try again.";
  const names = listNames(answer.names);
  return `${names} could not be read, so no discussion was started. Your ideas are unchanged. Remove ${answer.names.length === 1 ? "it" : "them"} or attach ${answer.names.length === 1 ? "it" : "them"} again.`;
}

const without = <Item>(items: ReadonlySet<Item>, gone: Item[]) => new Set([...items].filter((item) => !gone.includes(item)));

/** Everything about notes that outlives a single screen. What is chosen stays chosen while someone reads the evidence. */
export function useIdeas({ panes, onProblem, onShow, onReopen }: IdeasOptions) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [jump, setJump] = useState<SourceJump>();
  const [notice, setNotice] = useState<IdeaNotice>();
  /** By project, until the core has said that it is saved. The same words keep their ID, so a lost answer never saves them twice. */
  const attempts = useRef(new Map<string, { ideaId: string; text: string }>());
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(new Set());
  const [paneWidth, setPaneWidth] = useState<number>();
  /** Of the editor in the Ideas dialog, until the window closes. */
  const editorWidth = useRef<number>(undefined);
  const isStarting = useRef(false);
  /** The last try that got no answer. */
  const starting = useRef<{ key: string; discussionId: string }>(undefined);
  /** By project, until the window closes. Nothing on screen depends on it while the dialog is open. */
  const views = useRef(new Map<string, PageView>());

  const flip = (change: typeof setChecked) => (id: string) => change((current) => (current.has(id) ? without(current, [id]) : new Set(current).add(id)));

  /** The core keeps the notes as a draft first. From there on it is an ordinary message, and it is sent at most once. */
  const start = async (projectId: string, ideaIds: string[]) => {
    const { workspace } = useWorkspaceStore.getState();
    const project = workspace?.projects.find(({ id }) => id === projectId);
    if (!workspace || !project || isStarting.current) return;
    isStarting.current = true;
    try {
      // Files that were just pasted belong to the idea, too.
      const unfinished = (await Promise.all(ideaIds.map(filesSettled))).filter(Boolean);
      if (unfinished.length > 0) return onProblem(`${unfinished.join(" ")} No discussion was started.`);
      const areSaved = await Promise.all(ideaIds.map(ensureSaved));
      if (areSaved.includes(false)) return onProblem("The last words of a note are not saved, so nothing was sent. Try again.");
      const { notes } = useWorkspaceStore.getState().workspace!.ideas;
      const key = JSON.stringify([projectId, ideaIds.map((id) => [id, writtenNote(id)?.text ?? notes.find((note) => note.id === id)?.text])]);
      // Until there is an answer, the same ideas ask for the same discussion, so trying again never starts two.
      const discussionId = starting.current?.key === key ? starting.current.discussionId : `discussion-${crypto.randomUUID()}`;
      starting.current = { key, discussionId };
      const created = await window.octave.ideas.start(discussionId, projectId, ideaIds).catch(() => undefined);
      if (created) starting.current = undefined;
      if (created?.status !== "accepted") return onProblem(created ? refusalOf(created) : "No discussion was started. Try again.");
      const agent = resolveAgent(workspace, project, { agent: null });
      const sent = agent && await sendDraft(discussionId, created.text, (id) =>
        window.octave.submitMessage(discussionId, id, created.text, agent),
      ).catch(() => undefined);
      const isSent = sent?.status === "accepted";
      if (agent && !sent) useWorkspaceStore.getState().holdDraft(discussionId, created.text);
      setChecked((current) => without(current, ideaIds));
      onShow(discussionId);
      if (!isSent) setUnsent((current) => new Set(current).add(discussionId));
    } finally {
      isStarting.current = false;
    }
  };

  const show = async (discussionId: string) => {
    const isClosed = useWorkspaceStore.getState().workspace?.discussions.find(({ id }) => id === discussionId)?.closedAt !== null;
    if (isClosed) return onReopen(discussionId);
    onShow(discussionId);
    return true;
  };

  return {
    viewOf: (projectId: string) => views.current.get(projectId),
    keepView: (view: PageView) => void views.current.set(view.place.projectId, view),
    editorWidth,
    checked,
    toggle: flip(setChecked),
    clearChecked: () => setChecked(new Set()),
    chosen,
    choose: flip(setChosen),
    unchoose: (ids: string[]) => setChosen((current) => without(current, ids)),
    start,
    show: (discussionId: string) => {
      setJump(undefined);
      return show(discussionId);
    },
    /** The composer says why, and what to do about it. */
    unsentProblem: (discussionId: string, state: WorkspaceState) => {
      const isWaiting = unsent.has(discussionId) && Boolean(state.drafts[discussionId]) && !state.runs.some((run) => run.discussionId === discussionId);
      return isWaiting ? "Not sent yet. Your notes are in the draft." : "";
    },
    jump,
    goTo: async (source: IdeaSource) => {
      setJump({ source });
      // A jump that stays behind would move the discussion the next time it opens.
      if (!(await show(source.discussionId))) setJump(undefined);
    },
    clearJump: () => setJump(undefined),
    notice,
    clearNotice: () => setNotice(undefined),
    /** Saves the draft of a project as an idea. The notice says what came of it. */
    capture: async (projectId: string, text: string, discussionId: string | null) => {
      const known = attempts.current.get(projectId);
      const attempt = known?.text === text ? known : { ideaId: newId(), text };
      attempts.current.set(projectId, attempt);
      const result = await window.octave.ideas.capture(attempt.ideaId, projectId, text).catch(() => undefined);
      const isSaved = result?.status === "accepted";
      if (isSaved) {
        if (attempts.current.get(projectId) === attempt) attempts.current.delete(projectId);
        useWorkspaceStore.getState().clearSubmitted({ type: "idea", projectId }, text);
      }
      setNotice({ ideaId: attempt.ideaId, projectId, discussionId, hasFailed: !isSaved });
      return isSaved;
    },
    saveFrom: async (projectId: string, ideaId: string, text: string, source: IdeaSource) => {
      const result = await window.octave.ideas.save(ideaId, projectId, text, source).catch(() => undefined);
      if (result?.status !== "accepted") return false;
      setNotice({ ideaId, projectId, discussionId: source.discussionId, hasFailed: false });
      return true;
    },
    isPaneOpen: (discussionId: string) => panes.isOpen(discussionId, "ideas"),
    togglePane: (discussionId: string) => panes.toggle(discussionId, "ideas"),
    /** The core does not report a width back, and the pane goes away when it is closed. */
    paneWidth,
    savePaneWidth: (width: number) => {
      setPaneWidth(width);
      return window.octave.ideas.savePaneWidth(width);
    },
  };
}

export type IdeasControl = ReturnType<typeof useIdeas>;
