import type { SkillId } from "@octave/agent-acp/instructions";
import { useState } from "react";
import { nextOpening } from "./pane-dismissal.ts";

type TogglePane = "terminal" | "ideas" | "studio" | "review" | "knowledge" | "brief" | "scope";
/** The commits are looked at rarely, so a review opens on the changes. */
export type ReviewTab = "changes" | "commits";
export type ImageTarget = { entryId: string | undefined; attachmentId?: string };
/** What one chip beneath a reply stands for. */
export interface ReplySource {
  runId: string;
  name: SkillId | "knowledge";
}
/** The approved version of a brief that a mockup belongs to. */
export interface ReadyBrief {
  designId?: string | undefined;
  revisionId: string;
  number: number;
}
type Pane = { type: Exclude<TogglePane, "terminal"> } | { type: "terminal"; /** The repository in which a command was started, so it needs no shell. */ commandIn?: string } | { type: "file"; target: string; /** The discussion whose checkout has the file, when that is another one. */ from?: string | undefined; image?: ImageTarget | undefined; /** Picked in the tree, when the target is a folder. */ selected?: string | undefined } | { type: "source"; source: ReplySource } | { type: "mockup"; brief: ReadyBrief } | { type: "session"; sessionId: string };
type OpenPane = Pane & {
  openedAt: number;
  /** It slides out, and counts as closed. */
  isLeaving?: true;
  /** It took the place of another one. */
  isSwitch?: true;
  fromShortcut?: boolean;
};

/** One pane per discussion, remembered until the window reloads. */
export function useDiscussionPanes() {
  const [open, setOpen] = useState<Readonly<Record<string, OpenPane | undefined>>>({});
  /** When someone last opened the pane of an experiment. It can stand beside another one. */
  const [experiments, setExperiments] = useState<Readonly<Record<string, number | undefined>>>({});
  const [briefWidth, setBriefWidth] = useState<number>();
  const [reviewWidth, setReviewWidth] = useState<number>();
  const [scopeWidth, setScopeWidth] = useState<number>();
  const [mockupWidth, setMockupWidth] = useState<number>();
  const [terminalWidth, setTerminalWidth] = useState<number>();
  const [sourceWidth, setSourceWidth] = useState<number>();
  const [sessionWidth, setSessionWidth] = useState<number>();
  /** The turn that a review is about. Without one, that is the whole implementation. */
  const [turns, setTurns] = useState<Readonly<Record<string, string | undefined>>>({});
  const setTurn = (discussionId: string, runId: string | undefined) => setTurns((current) => ({ ...current, [discussionId]: runId }));
  const [reviewTabs, setReviewTabs] = useState<Readonly<Record<string, ReviewTab>>>({});
  const setReviewTab = (discussionId: string, tab: ReviewTab) => setReviewTabs((current) => ({ ...current, [discussionId]: tab }));
  // Only the latest jump is pending, even when the discussion changes.
  const [jump, setJump] = useState<{ discussionId: string; id: string }>();
  const opened = (before: OpenPane | undefined, pane: Pane): OpenPane => ({ ...pane, openedAt: nextOpening(), ...(before && !before.isLeaving && { isSwitch: true }) });
  const show = (discussionId: string, pane: Pane) => setOpen((current) => ({ ...current, [discussionId]: opened(current[discussionId], pane) }));
  const shown = (discussionId: string) => (open[discussionId]?.isLeaving ? undefined : open[discussionId]);
  return {
    /** Also while it slides out. */
    active: (discussionId: string) => open[discussionId],
    isOpen: (discussionId: string, type: TogglePane) => shown(discussionId)?.type === type,
    show,
    /** An experiment starts with its pane open, before anything else can be. */
    experimentOpenedAt: (discussionId: string) => experiments[discussionId] ?? 0,
    experimentOpened: (discussionId: string) => setExperiments((current) => ({ ...current, [discussionId]: nextOpening() })),
    toggle(discussionId: string, type: TogglePane, source?: "shortcut" | "button") {
      if (type === "review") {
        setJump(undefined);
        if (shown(discussionId)?.type !== "review") {
          setTurn(discussionId, undefined);
          setReviewTab(discussionId, "changes");
        }
      }
      setOpen((current) => {
        const before = current[discussionId];
        return { ...current, [discussionId]: before?.type === type && !before.isLeaving ? { ...before, isLeaving: true } : { ...opened(before, { type }), fromShortcut: source === "shortcut" } };
      });
    },
    close: (discussionId: string) => setOpen((current) => {
      const pane = current[discussionId];
      return pane && !pane.isLeaving ? { ...current, [discussionId]: { ...pane, isLeaving: true } } : current;
    }),
    /** The target stays the folder. */
    selectFile: (discussionId: string, selected: string | undefined) => setOpen((current) => {
      const pane = current[discussionId];
      return pane?.type === "file" ? { ...current, [discussionId]: { ...pane, selected } } : current;
    }),
    /** It has slid out. Does nothing when something else took its place. */
    gone: (discussionId: string) => setOpen((current) => (current[discussionId]?.isLeaving ? { ...current, [discussionId]: undefined } : current)),
    showComment(discussionId: string, id: string) {
      setJump({ discussionId, id });
      // Comments belong to all changes.
      setTurn(discussionId, undefined);
      setReviewTab(discussionId, "changes");
      show(discussionId, { type: "review" });
    },
    turnOf: (discussionId: string) => turns[discussionId],
    setTurn,
    reviewTabOf: (discussionId: string): ReviewTab => reviewTabs[discussionId] ?? "changes",
    setReviewTab,
    showTurn(discussionId: string, runId: string) {
      setJump(undefined);
      setTurn(discussionId, runId);
      setReviewTab(discussionId, "changes");
      if (shown(discussionId)?.type !== "review") show(discussionId, { type: "review" });
    },
    sourceOf(discussionId: string) {
      const pane = shown(discussionId);
      return pane?.type === "source" ? pane.source : undefined;
    },
    /** The linked session that is shown beside the discussion. */
    sessionOf(discussionId: string) {
      const pane = shown(discussionId);
      return pane?.type === "session" ? pane.sessionId : undefined;
    },
    /** The brief whose mockup is open. */
    mockupOf(discussionId: string) {
      const pane = shown(discussionId);
      return pane?.type === "mockup" ? [pane.brief.revisionId, pane.brief.designId].filter(Boolean).join("/") : undefined;
    },
    terminalWidth,
    setTerminalWidth,
    scopeWidth,
    setScopeWidth,
    mockupWidth,
    setMockupWidth,
    briefWidth,
    setBriefWidth,
    reviewWidth,
    setReviewWidth,
    sourceWidth,
    setSourceWidth,
    sessionWidth,
    setSessionWidth,
    jump,
    clearJump: () => setJump(undefined),
  };
}

export type DiscussionPanes = ReturnType<typeof useDiscussionPanes>;
