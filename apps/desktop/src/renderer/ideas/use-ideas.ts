import { useWorkspaceStore } from "../workspace.ts";
import { resolveAgent, type IdeaSource, type IdeasResults } from "@octave/contracts";
import { useRef, useState } from "react";
import { sendDraft } from "../submissions.ts";
import type { DiscussionPanes } from "../panes.ts";
import type { WorkspaceState } from "../workspace-state.ts";
import type { PageView } from "./page-view.ts";
import { ensureSaved } from "./written-notes.ts";

/** A passage to go to. The conversation takes it once. */
export interface SourceJump {
  source: IdeaSource;
}

/** What was just saved from a conversation, so it can be opened or taken back there. */
export interface Receipt {
  discussionId: string;
  ideaId: string;
}

/** A thought beside a conversation. Kept until its words are saved. */
export interface Capture {
  ideaId: string;
  initial: string;
  source: IdeaSource;
}

interface IdeasOptions {
  panes: DiscussionPanes;
  onProblem: (problem: string) => void;
  onShow: (discussionId: string) => void;
  onReopen: (discussionId: string) => Promise<boolean>;
}

type StartRejection = Extract<IdeasResults["idea.start"], { status: "rejected" }>["reason"];
const refusals: Partial<Record<StartRejection, string>> = {
  "empty-idea": "One of these notes is empty. Write something in it, or leave it out.",
  "too-long": "These notes are too long for one message. Choose fewer.",
};

const without = <Item>(items: ReadonlySet<Item>, gone: Item[]) => new Set([...items].filter((item) => !gone.includes(item)));

/** Everything about notes that outlives a single screen. What is chosen stays chosen while someone reads the evidence. */
export function useIdeas({ panes, onProblem, onShow, onReopen }: IdeasOptions) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [jump, setJump] = useState<SourceJump>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [captures, setCaptures] = useState<Readonly<Record<string, Capture>>>({});
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(new Set());
  const [paneWidth, setPaneWidth] = useState<number>();
  const isStarting = useRef(false);
  /** By project, until the window closes. Nothing on screen depends on it while a page is open. */
  const views = useRef(new Map<string, PageView>());

  const flip = (change: typeof setChecked) => (id: string) => change((current) => (current.has(id) ? without(current, [id]) : new Set(current).add(id)));

  /** The core keeps the notes as a draft first. From there on it is an ordinary message, and it is sent at most once. */
  const start = async (projectId: string, ideaIds: string[]) => {
    const { workspace } = useWorkspaceStore.getState();
    const project = workspace?.projects.find(({ id }) => id === projectId);
    if (!workspace || !project || isStarting.current) return;
    isStarting.current = true;
    try {
      const areSaved = await Promise.all(ideaIds.map(ensureSaved));
      if (areSaved.includes(false)) return onProblem("The last words of a note are not saved, so nothing was sent. Try again.");
      const discussionId = `discussion-${crypto.randomUUID()}`;
      const created = await window.octave.ideas.start(discussionId, projectId, ideaIds).catch(() => undefined);
      if (created?.status !== "accepted") return onProblem((created && refusals[created.reason]) ?? "No discussion was started. Try again.");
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
    captures,
    keepCapture: (capture: Capture) => setCaptures((current) => ({ ...current, [capture.source.discussionId]: capture })),
    receipt,
    setReceipt,
    saveFrom: async (projectId: string, ideaId: string, text: string, source: IdeaSource) => {
      const result = await window.octave.ideas.save(ideaId, projectId, text, source).catch(() => undefined);
      if (result?.status !== "accepted") return false;
      setReceipt({ discussionId: source.discussionId, ideaId });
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
