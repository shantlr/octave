import { isLive, renderMessage, resolveAgent, maxMessageLength, withSelectedDesign, type DesignPlace, type DesignRevision, type SelectedDesign, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch } from "react";
import type { Action } from "../workspace-state.ts";
import { askInDraft, type Ask } from "./ask.ts";
import type { CanvasMemory } from "./canvas-layout.ts";
import { useDesignComments } from "./use-design-comments.ts";
import type { DiscussionPanes } from "../panes.ts";
import { designFileName, designTitle, prepareDesign } from "./preview-document.ts";
import { sendDraft } from "../submissions.ts";
import { hasPage } from "../draft-message.ts";
import { lookAt, type Designs, type Look } from "./studio-state.ts";

export type Viewport = "pane" | "desktop" | "phone";

interface View extends Look {
  replyRunId?: string | undefined;
  /** The Studio covered the message and had to close first, so the selection still goes with the next one. */
  isKept?: boolean;
  /** Kept while another pane or discussion is open. */
  pasted?: string;
  /** What just happened, or did not. */
  notice?: { text: string; isProblem: boolean } | undefined;
}

/** The revision that goes along with a message. */
export interface Selected {
  revision: DesignRevision;
  design: SelectedDesign;
  /** The Studio is closed, and only the next message gets it. */
  isKept: boolean;
}

interface StudioOptions {
  workspace: WorkspaceSnapshot | undefined;
  dispatch: Dispatch<Action>;
  panes: DiscussionPanes;
}

/** shortcut: grows until the window reloads. Drop the oldest once discussions have hundreds of large designs. */
const markup = new Map<string, string>();

async function readMarkup(revisionId: string) {
  const known = revisionId ? markup.get(revisionId) : undefined;
  if (known !== undefined) return known;
  const result = await window.octave.designs.get(revisionId).catch(() => undefined);
  if (result?.status !== "loaded") return undefined;
  if (!result.design.studio) markup.set(revisionId, result.design.html);
  return result.design.html;
}

export function useMarkup(revisionId: string | undefined, digest?: string) {
  const [loaded, setLoaded] = useState<{ revisionId: string; html: string | null }>();
  const known = revisionId ? markup.get(revisionId) : undefined;
  useEffect(() => {
    let isCurrent = true;
    if (revisionId && known === undefined) void readMarkup(revisionId).then((html) => isCurrent && setLoaded({ revisionId, html: html ?? null }));
    return () => {
      isCurrent = false;
    };
  }, [revisionId, known, digest]);
  return known ?? (loaded && loaded.revisionId === revisionId ? loaded.html : undefined);
}

/** Everything about the Studio that outlives its pane. */
export function useStudio({ workspace, dispatch, panes }: StudioOptions) {
  const [views, setViews] = useState<Readonly<Record<string, View>>>({});
  const [viewport, setViewport] = useState<Viewport>("pane");
  const [paneWidth, setPaneWidth] = useState<number>();
  /** Where writing goes on after a request was put into the draft. The composer takes it once. */
  const [cursor, setCursor] = useState<{ discussionId: string; at: number }>();
  /** Changes with every move of the pointer, so it is not part of the state. */
  const [canvases] = useState(() => new Map<string, CanvasMemory>());
  const isBusy = useRef(false);
  const latest = useRef(workspace);
  useLayoutEffect(() => {
    latest.current = workspace;
  }, [workspace]);

  const change = (discussionId: string, next: View) => setViews((current) => ({ ...current, [discussionId]: { ...current[discussionId], notice: undefined, ...next } }));
  const setKept = (discussionId: string, isKept: boolean) => setViews((current) => ((current[discussionId]?.isKept ?? false) === isKept ? current : { ...current, [discussionId]: { ...current[discussionId], isKept } }));
  const problem = (discussionId: string, text: string) => change(discussionId, { notice: { text, isProblem: true } });
  /** A second click while the first is being saved would make the same design twice. */
  const once = async <Result,>(work: () => Promise<Result>) => {
    if (isBusy.current) return undefined;
    isBusy.current = true;
    try {
      return await work();
    } finally {
      isBusy.current = false;
    }
  };
  const show = (discussionId: string, view: View) => {
    change(discussionId, { ...view, isKept: false });
    panes.show(discussionId, { type: "studio" });
  };
  const withRevision = async (revision: Pick<DesignRevision, "id" | "discussionId">, design: SelectedDesign, message: string, backendId: string) => {
    if (design.path !== null) return withSelectedDesign(design, message);
    const html = await readMarkup(revision.id);
    if (html === undefined || !latest.current) return undefined;
    const whole = withSelectedDesign(design, message, hasPage(latest.current, revision.discussionId, backendId, html) ? "sent" : { html });
    return whole.length > maxMessageLength ? withSelectedDesign(design, message, "too-long") : whole;
  };
  // Read the saved target and receiver together, even if the pane has since switched discussions.
  const sendComment = async (discussionId: string, id: string) => {
    const snapshot = await window.octave.getWorkspace();
    const comment = snapshot.designComments.find((item) => item.id === id && item.discussionId === discussionId);
    const discussion = snapshot.discussions.find((item) => item.id === discussionId);
    const project = snapshot.projects.find((item) => item.id === discussion?.homeProjectId);
    if (!comment || !discussion || !project) return false;
    const live = snapshot.runs.find((run) => run.discussionId === discussionId && isLive(run.status));
    const agent = live?.agent ?? resolveAgent(snapshot.defaultAgent, project, discussion);
    if (!agent) return false;
    const { revisionId, label, title, path } = comment;
    const text = await withRevision({ id: revisionId, discussionId }, { label, title, path }, renderMessage("", [], [], [comment]), agent.backendId);
    if (!text) return false;
    const parts = { text: "", commentIds: [id] };
    // Each pending note has its own retry ID, independent of the discussion draft.
    const result = live
      ? await sendDraft(id, text, (submissionId) => window.octave.steerRun(discussionId, live.id, submissionId, text, parts))
      : await sendDraft(id, text, (submissionId) => window.octave.submitMessage(discussionId, submissionId, text, agent, parts));
    return result.status === "accepted";
  };
  const comments = useDesignComments(workspace?.designComments, (revisionId, discussionId) => show(discussionId, { revisionId, screen: "revision" }), sendComment);
  const add = async (discussionId: string, html: string, place: DesignPlace) => {
    const result = await window.octave.designs.add({ revisionId: `design-${crypto.randomUUID()}`, discussionId, title: designTitle(html), html, source: { kind: "paste" }, place }).catch(() => undefined);
    return result?.status === "accepted" ? result.revisionId : undefined;
  };

  return {
    view: (discussionId: string): View => views[discussionId] ?? {},
    isOpen: (discussionId: string) => panes.isOpen(discussionId, "studio"),
    /** `isCovering` when nobody could write beside it. */
    close: (discussionId: string, isCovering: boolean) => {
      setKept(discussionId, isCovering);
      panes.close(discussionId);
    },
    toggle: (discussionId: string) => {
      setKept(discussionId, false);
      panes.toggle(discussionId, "studio");
    },
    /** What the next message is about. */
    selected: (designs: Designs, discussionId: string): Selected | undefined => {
      const view = views[discussionId] ?? {};
      const isOpen = panes.isOpen(discussionId, "studio");
      if (!isOpen && !view.isKept) return undefined;
      const { selected } = lookAt(designs, view);
      return selected && { revision: selected, design: { label: designs.label(selected), title: selected.title, path: selected.studio?.path ?? null }, isKept: !isOpen };
    },
    /** After the message has left, or when the person does not want it. */
    dropKept: (discussionId: string) => setKept(discussionId, false),
    /** The message with the selected revision in front. A page without a file goes along once for each agent. Undefined when it could not be read. */
    withSelected: ({ revision, design }: Selected, message: string, backendId: string) => withRevision(revision, design, message, backendId),
    /** Shows a revision as it was, whatever came after it. */
    open: (revision: DesignRevision, replyRunId?: string) => show(revision.discussionId, { revisionId: revision.id, replyRunId, screen: "revision" }),
    showCanvas: (discussionId: string) => change(discussionId, { screen: "canvas" }),
    showRevision: (discussionId: string) => change(discussionId, { screen: "revision" }),
    /** What each discussion looked at in its canvas, until the window reloads. */
    canvases,
    startPaste: (discussionId: string) => change(discussionId, { screen: "paste" }),
    setPasted: (discussionId: string, pasted: string) => change(discussionId, { pasted }),
    leavePaste: (discussionId: string) => setViews((current) => ({ ...current, [discussionId]: { ...current[discussionId], screen: undefined, notice: undefined } })),
    viewport,
    setViewport,
    paneWidth,
    savePaneWidth: (width: number) => {
      setPaneWidth(width);
      return window.octave.designs.savePaneWidth(width);
    },
    paste: (discussionId: string, html: string, place: DesignPlace) =>
      once(async () => {
        const revisionId = await add(discussionId, html, place);
        if (revisionId === undefined) return problem(discussionId, "The design was not saved. Your text is still here, so you can try again.");
        show(discussionId, { revisionId, screen: "revision", pasted: "" });
      }),
    /** The copy becomes the current revision. The canvas stays open and shows it there. */
    branch: (from: DesignRevision, isOnCanvas = false) =>
      once(async () => {
        const selectedId = views[from.discussionId]?.revisionId;
        const result = await window.octave.designs.branch(`design-${crypto.randomUUID()}`, from.id).catch(() => undefined);
        if (result?.status !== "accepted") return problem(from.discussionId, "The new direction was not saved. Try again.");
        const { revisionId } = result;
        if (!isOnCanvas) change(from.discussionId, { revisionId, screen: "revision" });
        // Someone may have opened a card while the copy was saved. Then that stays, and the copy waits on the canvas.
        else setViews((current) => {
          const now = current[from.discussionId];
          const hasStayed = now?.screen !== "revision" && now?.screen !== "paste" && now?.revisionId === selectedId;
          return hasStayed ? { ...current, [from.discussionId]: { ...now, notice: undefined, revisionId } } : current;
        });
        return revisionId;
      }),
    approve: (revision: DesignRevision) =>
      once(async () => {
        const result = await window.octave.designs.approve(`approval-${crypto.randomUUID()}`, revision.id).catch(() => undefined);
        if (result?.status !== "accepted") problem(revision.discussionId, "The approval was not saved. Try again.");
      }),
    exportHtml: (revision: DesignRevision, label: string) =>
      once(async () => {
        const html = await readMarkup(revision.id);
        const result = html === undefined ? undefined : await window.octave.designs.exportHtml(designFileName(revision.title, label), prepareDesign(html).file).catch(() => undefined);
        if (result?.status === "cancelled") return;
        change(revision.discussionId, { notice: result?.status === "saved" ? { text: `Exported ${label}.`, isProblem: false } : { text: `${label} was not exported. Try again.`, isProblem: true } });
      }),
    /** Only writes into the draft. Sending stays with the person and the composer. */
    ask: async (discussionId: string, request: Ask) => {
      if (!workspace) return;
      // The Studio only sees the files of a discussion. The checkout of an implementation has none for it, so the person pastes a page from there.
      const asksForText = workspace.implementations.some((item) => item.discussionId === discussionId);
      const { text, cursor: at } = askInDraft(latest.current?.drafts[discussionId] ?? "", request, asksForText);
      if (text.length > maxMessageLength) return problem(discussionId, "Your message is too long for this request.");
      dispatch({ type: "draft", discussionId, text });
      setCursor({ discussionId, at });
      if (asksForText) change(discussionId, { notice: { text: "The agent will reply with HTML. Paste it here to see it.", isProblem: false } });
      await window.octave.saveDraft(discussionId, text).catch(() => problem(discussionId, "Your draft was not saved."));
    },
    comments,
    cursor,
    clearCursor: () => setCursor(undefined),
  };
}

export type StudioControl = ReturnType<typeof useStudio>;
