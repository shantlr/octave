import { isLive, maxMessageLength, resolveAgent, type DesignPlace, type DesignRevision, type DesignSource, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch } from "react";
import type { Action } from "../workspace-state.ts";
import { askInDraft, type Ask } from "./ask.ts";
import type { CanvasMemory } from "./canvas-layout.ts";
import { useDesignComments } from "./use-design-comments.ts";
import type { DiscussionPanes } from "../panes.ts";
import { designFileName, designTitle, prepareDesign } from "./preview-document.ts";
import { designsOf, isKnownToAgent } from "./studio-state.ts";

export type Viewport = "pane" | "desktop" | "phone";

interface View {
  /** The next revision continues from here. Without a choice, that is the newest one. */
  revisionId?: string;
  screen?: "canvas" | "revision" | "paste" | undefined;
  /** Kept while another pane or discussion is open. */
  pasted?: string;
  /** What just happened, or did not. */
  notice?: { text: string; isProblem: boolean } | undefined;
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

  // Discover new files even when the discussion was started outside Studio.
  const seen = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (!workspace) return;
    const revisions = workspace.designs.revisions.filter(revision => revision.studio);
    for (const revision of revisions) {
      if (seen.current && !seen.current.has(revision.id) && !panes.isOpen(revision.discussionId, "studio")) panes.show(revision.discussionId, { type: "studio" });
    }
    seen.current = new Set(revisions.map(revision => revision.id));
  }, [workspace, panes]);

  const change = (discussionId: string, next: View) => setViews((current) => ({ ...current, [discussionId]: { ...current[discussionId], notice: undefined, ...next } }));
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
    change(discussionId, view);
    panes.show(discussionId, { type: "studio" });
  };
  const comments = useDesignComments(workspace?.designComments, (revisionId, discussionId) => show(discussionId, { revisionId, screen: "revision" }));
  const receiverOf = (workspace: WorkspaceSnapshot, discussionId: string) => {
    const discussion = workspace.discussions.find(({ id }) => id === discussionId)!;
    const project = workspace.projects.find(({ id }) => id === discussion.homeProjectId)!;
    return workspace.runs.find((run) => run.discussionId === discussionId && isLive(run.status))?.agent ?? resolveAgent(workspace.defaultAgent, project, discussion);
  };
  const add = async (discussionId: string, html: string, source: Exclude<DesignSource, { kind: "branch" }>, place: DesignPlace) => {
    const result = await window.octave.designs.add({ revisionId: `design-${crypto.randomUUID()}`, discussionId, title: designTitle(html), html, source, place }).catch(() => undefined);
    return result?.status === "accepted" ? result.revisionId : undefined;
  };

  return {
    view: (discussionId: string): View => views[discussionId] ?? {},
    isOpen: (discussionId: string) => panes.isOpen(discussionId, "studio"),
    toggle: (discussionId: string) => panes.toggle(discussionId, "studio"),
    /** Shows a revision as it was, whatever came after it. */
    open: (revision: DesignRevision) => show(revision.discussionId, { revisionId: revision.id, screen: "revision" }),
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
        const revisionId = await add(discussionId, html, { kind: "paste" }, place);
        if (revisionId === undefined) return problem(discussionId, "The design was not saved. Your text is still here, so you can try again.");
        show(discussionId, { revisionId, screen: "revision", pasted: "" });
      }),
    /** Several designs of one reply are alternatives, so each gets a direction of its own. */
    openReply: (discussionId: string, entryId: string, blocks: { html: string; block: number }[], place: DesignPlace) =>
      once(async () => {
        let revisionId: string | undefined;
        for (const { html, block } of blocks) {
          revisionId = await add(discussionId, html, { kind: "reply", entryId, block }, place);
          if (revisionId === undefined) return show(discussionId, { notice: { text: "The design could not be opened. Try again.", isProblem: true } });
        }
        show(discussionId, { ...(revisionId !== undefined && { revisionId }), screen: blocks.length > 1 ? "canvas" : "revision" });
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
    ask: async (discussionId: string, ask: Exclude<Ask, { type: "changes" }> | DesignRevision) => {
      if (!workspace) return;
      const receiver = receiverOf(workspace, discussionId);
      const files = (receiver?.backendId === "codex" || receiver?.backendId === "claude-code") && !workspace.implementations.some(item => item.discussionId === discussionId);
      let request: Ask;
      if ("type" in ask) request = ask;
      else if (ask.studio) {
        request = { type: "changes", title: ask.title, label: ask.studio.path };
      } else {
        const designs = designsOf(workspace.designs, discussionId);
        const isKnown = isKnownToAgent(ask, designs, workspace, receiver?.backendId);
        const html = isKnown ? undefined : await readMarkup(ask.id);
        if (!isKnown && html === undefined) return problem(discussionId, "The design could not be read, so nothing was added to your message. Try again.");
        request = { type: "changes", title: ask.title, label: designs.label(ask), ...(html !== undefined && { html }) };
      }
      // Someone may have typed while the markup was read.
      const { text, cursor: at } = askInDraft(latest.current?.drafts[discussionId] ?? "", request, files && ("type" in ask || !!ask.studio));
      if (text.length > maxMessageLength) return problem(discussionId, "This design is too long to send along with a message.");
      dispatch({ type: "draft", discussionId, text });
      setCursor({ discussionId, at });
      await window.octave.saveDraft(discussionId, text).catch(() => problem(discussionId, "Your draft was not saved."));
    },
    comments,
    /** Comments name a part of a page. The agent needs the page as well, unless it is a file or its own last answer. */
    needsPage: (revision: DesignRevision) => {
      if (!workspace || revision.studio) return false;
      const { discussionId } = revision;
      const designs = designsOf(workspace.designs, discussionId);
      const isAdded = workspace.drafts[discussionId]?.startsWith(`Change the mockup “${revision.title}” (${designs.label(revision)}): `);
      return !isAdded && !isKnownToAgent(revision, designs, workspace, receiverOf(workspace, discussionId)?.backendId);
    },
    cursor,
    clearCursor: () => setCursor(undefined),
  };
}

export type StudioControl = ReturnType<typeof useStudio>;
