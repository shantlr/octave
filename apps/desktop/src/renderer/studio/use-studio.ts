import { useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { mainOf, receiverOf, receiversOf } from "../conversation/threads.ts";
import { isLive, renderMessage, resolveAgent, maxMessageLength, renderTweak, withSelectedDesign, type DesignPlace, type DesignRevision, type SelectedDesign, type SubmittedDraft, type TweakAction, type TweakPart, type TweakSettings, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { askInDraft, type Ask } from "./ask.ts";
import type { CanvasMemory } from "./canvas-layout.ts";
import { useDesignComments } from "./use-design-comments.ts";
import { useTweaks } from "./use-tweaks.ts";
import { explainRejection, explainSteer } from "../agent-choice.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { designFileName, designTitle, prepareDesign } from "./preview-document.ts";
import { sendDraft } from "../submissions.ts";
import { hasPage } from "../draft-message.ts";
import { firstDevice, type Device } from "./devices.ts";
import { lookAt, type Designs, type Look } from "./studio-state.ts";

export type Viewport = "auto" | "desktop" | "phone";

interface View extends Look {
  horizontal?: boolean;
  flow?: string | undefined;
  /** The steps of the canvas whose designs are all shown. */
  openHistories?: readonly string[];
  replyRunId?: string | undefined;
  /** Kept while another pane or discussion is open. */
  pasted?: string;
  /** What just happened, or did not. */
  notice?: { text: string; isProblem: boolean } | undefined;
}

/** The revision that goes along with a message. */
export interface Selected {
  revision: DesignRevision;
  design: SelectedDesign;
}

interface StudioOptions {
  active?: import("@octave/contracts").Discussion | undefined;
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
export function useStudio({ panes, active }: StudioOptions) {
  const viewId = (id: string) => active?.focus?.mainId === id ? active.id : id;
  const changeDraft = useWorkspaceStore(state => state.changeDraft);
  const [views, setViews] = useState<Readonly<Record<string, View>>>({});
  const [viewport, setViewport] = useState<Viewport>("auto");
  const [device, setDevice] = useState<Device>(firstDevice);
  const [hasFrame, setHasFrame] = useState(true);
  const [paneWidth, setPaneWidth] = useState<number>();
  /** Where writing goes on after a request was put into the draft. The composer takes it once. */
  const [cursor, setCursor] = useState<{ discussionId: string; at: number }>();
  /** Changes with every move of the pointer, so it is not part of the state. */
  const [canvases] = useState(() => new Map<string, CanvasMemory>());
  const isBusy = useRef(false);
  const change = (discussionId: string, next: View) => setViews((current) => ({ ...current, [viewId(discussionId)]: { ...current[viewId(discussionId)], notice: undefined, ...next } }));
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
  /** `threadId` is where the message goes, because each thread has an agent session of its own. */
  const withRevision = async (revisionId: string, design: SelectedDesign, message: string, backendId: string, threadId: string) => {
    if (design.path !== null) return withSelectedDesign(design, message);
    const html = await readMarkup(revisionId);
    const state = useWorkspaceStore.getState();
    if (html === undefined || !state.workspace) return undefined;
    const whole = withSelectedDesign(design, message, hasPage({ runs: state.runs, entries: entriesOf(threadId)(state) }, threadId, backendId, html) ? "sent" : { html });
    return whole.length > maxMessageLength ? withSelectedDesign(design, message, "too-long") : whole;
  };
  /** To the agent that works in the discussion, or else as its next message. Undefined when there is no agent for it. */
  const receiverIn = (snapshot: WorkspaceSnapshot, discussionId: string) => {
    const discussion = snapshot.discussions.find((item) => item.id === discussionId);
    const project = snapshot.projects.find((item) => item.id === discussion?.homeProjectId);
    if (!discussion || !project) return undefined;
    const live = snapshot.runs.find((run) => run.discussionId === discussionId && isLive(run.status));
    const agent = live?.agent ?? resolveAgent(snapshot, project, discussion);
    if (!agent) return undefined;
    /** Each kind of message has its own retry ID, independent of the discussion draft. */
    const deliver = async (key: string, text: string, parts: SubmittedDraft) => {
      if (live) {
        const result = await sendDraft(key, text, (submissionId) => window.octave.steerRun(discussionId, live.id, submissionId, text, parts));
        return result.status === "accepted" ? undefined : explainSteer(result);
      }
      const result = await sendDraft(key, text, (submissionId) => window.octave.submitMessage(discussionId, submissionId, text, agent, parts));
      return result.status === "accepted" ? undefined : explainRejection(result);
    };
    return { agent, deliver };
  };
  // Read the saved target and receiver together, even if the pane has since switched discussions.
  const sendComment = async (discussionId: string, id: string) => {
    const snapshot = await window.octave.getWorkspace();
    const comment = snapshot.designComments.find((item) => item.id === id && item.discussionId === discussionId);
    const receiver = receiverIn(snapshot, discussionId);
    if (!comment || !receiver) return false;
    const { revisionId, label, title, path } = comment;
    const text = await withRevision(revisionId, { label, title, path }, renderMessage("", [], [], [comment]), receiver.agent.backendId, discussionId);
    if (!text) return false;
    // Each pending note has its own retry ID for each thread.
    return (await receiver.deliver(`${id} ${discussionId}`, text, { text: "", commentIds: [id] })) === undefined;
  };
  const sendTweak = async (revision: DesignRevision, label: string, action: TweakAction, part: TweakPart, settings: TweakSettings) => {
    // The conversation beside the Studio, which can be a thread.
    const discussionId = viewId(revision.discussionId);
    const receiver = receiverIn(await window.octave.getWorkspace(), discussionId);
    if (!receiver) return "Choose an agent to send.";
    const text = withSelectedDesign({ label, title: revision.title, path: revision.studio?.path ?? null }, renderTweak(action, part, settings));
    const commit = action === "commit" && { commit: { revisionId: revision.id, part: part.id, settings } };
    return receiver.deliver(`${action} ${revision.id} ${part.id} ${discussionId}`, text, { text: "", commentIds: [], ...commit });
  };
  const commits = useWorkspaceStore(state => state.workspace?.designs.commits);
  const tweaks = useTweaks(commits, sendTweak);
  const designComments = useWorkspaceStore(state => state.workspace?.designComments);
  const discussionsNow = () => useWorkspaceStore.getState().workspace?.discussions ?? [];
  const comments = useDesignComments({
    comments: designComments,
    mainOf: (threadId) => mainOf(discussionsNow(), threadId),
    activeThread: viewId,
    receiver: (discussionId, threadId) => receiverOf(receiversOf(discussionsNow(), discussionId), threadId).id,
    show: (revisionId, discussionId) => show(discussionId, { revisionId, screen: "revision" }),
    send: sendComment,
  });
  const add = async (discussionId: string, html: string, place: DesignPlace) => {
    const result = await window.octave.designs.add({ revisionId: `design-${crypto.randomUUID()}`, discussionId, title: designTitle(html), html, source: { kind: "paste" }, place }).catch(() => undefined);
    return result?.status === "accepted" ? result.revisionId : undefined;
  };

  return {
    view: (discussionId: string): View => views[viewId(discussionId)] ?? {},
    isOpen: (discussionId: string) => panes.isOpen(discussionId, "studio"),
    close: panes.close,
    toggle: (discussionId: string) => panes.toggle(discussionId, "studio"),
    /** What the next message is about. */
    selected: (designs: Designs, discussionId: string): Selected | undefined => {
      if (!panes.isOpen(discussionId, "studio")) return undefined;
      const { selected } = lookAt(designs, views[viewId(discussionId)] ?? {});
      return selected && { revision: selected, design: { label: designs.label(selected), title: selected.title, path: selected.studio?.path ?? null } };
    },
    /** The message with the selected revision in front. A page without a file goes along once for each agent. Undefined when it could not be read. */
    withSelected: ({ revision, design }: Selected, message: string, backendId: string) => withRevision(revision.id, design, message, backendId, viewId(revision.discussionId)),
    /** Shows a revision as it was, whatever came after it. */
    open: (revision: DesignRevision, replyRunId?: string) => show(revision.discussionId, { revisionId: revision.id, replyRunId, screen: "revision" }),
    showCanvas: (discussionId: string) => change(discussionId, { screen: "canvas" }),
    showRevision: (discussionId: string) => change(discussionId, { screen: "revision" }),
    /** What each discussion looked at in its canvas, until the window reloads. */
    canvases,
    /** What the next message is about, without leaving the canvas. */
    select: (revision: DesignRevision) => change(revision.discussionId, { revisionId: revision.id }),
    setHistories: (discussionId: string, change: (open: readonly string[]) => readonly string[]) =>
      setViews((current) => {
        const id = viewId(discussionId);
        return { ...current, [id]: { ...current[id], openHistories: change(current[id]?.openHistories ?? []) } };
      }),
    setHorizontal: (discussionId: string, horizontal: boolean) => change(discussionId, { horizontal }),
    focusFlow: (discussionId: string, flow?: string) => change(discussionId, { flow }),
    organize: (revision: DesignRevision, operation: string, target = "") =>
      once(async () => {
        const result = await window.octave.designs.organize(revision.id, operation, target).catch(() => undefined);
        // A problem from an earlier try is over once it worked.
        if (result?.status === "accepted") return change(revision.discussionId, {});
        problem(revision.discussionId, operation === "remove" ? "The approval was not removed. Try again." : "Couldn’t update the flow. Keep only one approval per screen and try again.");
      }),
    /** It says what should be, so nothing is lost when several follow each other quickly. */
    setAside: async (revision: DesignRevision, isSetAside: boolean) => {
      const result = await window.octave.designs.setAside(revision.id, isSetAside).catch(() => undefined);
      if (result?.status !== "accepted") problem(revision.discussionId, result?.reason === "approved" ? "An approved mockup goes along to Handoff. Remove its approval first." : `The mockup was not ${isSetAside ? "set aside" : "brought back"}. Try again.`);
    },
    startPaste: (discussionId: string) => change(discussionId, { screen: "paste" }),
    setPasted: (discussionId: string, pasted: string) => change(discussionId, { pasted }),
    leavePaste: (discussionId: string) => setViews((current) => ({ ...current, [viewId(discussionId)]: { ...current[viewId(discussionId)], screen: undefined, notice: undefined } })),
    viewport,
    setViewport,
    /** Kept while another width is chosen. */
    phone: { device, hasFrame },
    setDevice,
    setHasFrame,
    /** One that is shown stays in the preview until another device is chosen. */
    removePhoneSize: async (discussionId: string, sizeId: string) => {
      const result = await window.octave.designs.removePhoneSize(sizeId).catch(() => undefined);
      if (result?.status !== "accepted") problem(discussionId, "The size was not removed. Try again.");
    },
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
        const selectedId = views[viewId(from.discussionId)]?.revisionId;
        const result = await window.octave.designs.branch(`design-${crypto.randomUUID()}`, from.id).catch(() => undefined);
        if (result?.status !== "accepted") return problem(from.discussionId, "The new direction was not saved. Try again.");
        const { revisionId } = result;
        if (!isOnCanvas) change(from.discussionId, { revisionId, screen: "revision" });
        // Someone may have opened a card while the copy was saved. Then that stays, and the copy waits on the canvas.
        else setViews((current) => {
          const now = current[viewId(from.discussionId)];
          const hasStayed = now?.screen !== "revision" && now?.screen !== "paste" && now?.revisionId === selectedId;
          return hasStayed ? { ...current, [viewId(from.discussionId)]: { ...now, notice: undefined, revisionId } } : current;
        });
        return revisionId;
      }),
    approve: (revision: DesignRevision) =>
      once(async () => {
        const result = await window.octave.designs.approve(`approval-${crypto.randomUUID()}`, revision.id).catch(() => undefined);
        if (result?.status === "accepted") return change(revision.discussionId, {});
        problem(revision.discussionId, "The approval was not saved. Try again.");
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
      const { workspace } = useWorkspaceStore.getState();
      if (!workspace) return;
      // The Studio only sees the files of a discussion. The checkout of an implementation has none for it, so the person pastes a page from there.
      const asksForText = workspace.implementations.some((item) => item.discussionId === discussionId);
      await changeDraft(viewId(discussionId), (draft) => {
        const { text, cursor: at } = askInDraft(draft, request, asksForText);
        if (text.length > maxMessageLength) return void problem(discussionId, "Your message is too long for this request.");
        setCursor({ discussionId, at });
        if (asksForText) change(discussionId, { notice: { text: "The agent will reply with HTML. Paste it here to see it.", isProblem: false } });
        return text;
      }).catch(() => problem(discussionId, "Your message could not be read. Try again."));
    },
    comments,
    tweaks,
    cursor,
    clearCursor: () => setCursor(undefined),
  };
}

export type StudioControl = ReturnType<typeof useStudio>;
