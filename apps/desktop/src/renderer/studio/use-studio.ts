import { useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { mainOf, receiverOf, receiversOf } from "../conversation/threads.ts";
import { isLive, renderMessage, resolveAgent, maxMessageLength, renderTweak, withSelectedDesign, type DesignComment, type DesignPlace, type DesignRevision, type DesignsSnapshot, type QuestionPaneSide, type SelectedDesign, type SubmittedDraft, type TweakAction, type TweakPart, type TweakSettings, type WorkspaceSnapshot, type WorkspaceView } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { askInDraft, type Ask } from "./ask.ts";
import type { CameraMemory } from "./map/map-camera.ts";
import { mapOf, versionsOf } from "./map/map-model.ts";
import { firstQuestion, leftOut, pageOf, replyLines, replyText, reviewItems, type ReplyLine, type ReplyParts, type ReviewItem } from "./map/review-items.ts";
import { useStopNotes, type NotePlace } from "./map/use-stop-notes.ts";
import { useDesignComments } from "./use-design-comments.ts";
import { useTweaks } from "./use-tweaks.ts";
import { explainRejection, explainSteer } from "../agent-choice.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { hasRoomBeside } from "../right-pane.tsx";
import { designFileName, designTitle, prepareDesign } from "./preview-document.ts";
import { sendDraft } from "../submissions.ts";
import { hasPage } from "../draft-message.ts";
import { firstDevice, type Device } from "./devices.ts";
import { designsOf, hasMap, lookAt, type Designs, type Focus, type Look } from "./studio-state.ts";

export type Viewport = "auto" | "desktop" | "phone";

/** A review of what is new and open, one screen after the other. */
export interface Tour {
  stops: readonly string[];
  at: number;
  /** It came with a screen that someone moved close to, and goes away with it. */
  isAuto: boolean;
  /** Only one line. */
  isFolded: boolean;
  /** Someone looks around on the map meanwhile. */
  isLoose: boolean;
  look: "before" | "after" | "both" | "all";
  /** The version to look at. Without it, the one that goes on. */
  revisionId?: string | undefined;
  /** The change that is shown on the page. */
  mark?: string | undefined;
  /** What each stop was about when it was first seen. Passing it or commenting on it makes that old for everyone else. */
  items: Readonly<Record<string, ReviewItem | undefined>>;
}

export interface StudioView extends Look, ReplyParts {
  generalNote?: string | undefined;
  focus?: Focus | undefined;
  flow?: string | undefined;
  /** By screen, the version that was set aside and is open at full size. */
  unfolded?: Readonly<Record<string, string | undefined>>;
  /** Screens that show everything that was set aside. */
  opened?: readonly string[];
  tour?: Tour | undefined;
  /** Screens whose question was left open. */
  skipped?: readonly string[];
  /** What the end of a review says. */
  after?: string | undefined;
  /** The Studio fills the window, and the conversation is out of sight. */
  isWide?: boolean;
  replyRunId?: string | undefined;
  /** Kept while another pane or discussion is open. */
  pasted?: string;
  /** What just happened, or did not. */
  notice?: { text: string; isProblem: boolean } | undefined;
}

/** Who gets a message does not depend on what was said before. */
const agentsOnly: WorkspaceView = { opened: [], ideas: [], drafts: [] };

/** The revision that goes along with a message. */
export interface Selected {
  revision: DesignRevision;
  design: SelectedDesign;
}

/** What the Studio adds to a message. */
export interface StudioReply {
  text: string;
  comments: DesignComment[];
  /** Once the message was taken. */
  accepted: () => Promise<void>;
}

/** What someone said in the Studio and did not send yet. */
export interface Waiting {
  comments: DesignComment[];
  lines: ReplyLine[];
  /** Also notes that are not saved yet. */
  count: number;
}

/** A screen that the map moves to. */
interface Wanted extends Focus {
  discussionId: string;
  isAside?: boolean;
  /** The Studio opens with it. `question` leads to what is open there, and `screen` to the screen itself. */
  opensWith?: "question" | "screen";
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
  const [views, setViews] = useState<Readonly<Record<string, StudioView>>>({});
  const [viewport, setViewport] = useState<Viewport>("auto");
  const [device, setDevice] = useState<Device>(firstDevice);
  const [hasFrame, setHasFrame] = useState(true);
  const [paneWidth, setPaneWidth] = useState<number>();
  const [questionPane, setQuestionPane] = useState<DesignsSnapshot["questionPane"]>({});
  /** Where writing goes on after a request was put into the draft. The composer takes it once. */
  const [cursor, setCursor] = useState<{ discussionId: string; at: number }>();
  /** Changes with every move of the pointer, so it is not part of the state. */
  const [cameras] = useState(() => new Map<string, CameraMemory>());
  /** The map goes there once it is on screen. */
  const [wanted, setWanted] = useState<Wanted>();
  /** By thread, the last reply that ended while the conversation was in sight. */
  const [heard, setHeard] = useState<Readonly<Record<string, string | undefined>>>({});
  const viewsNow = useRef(views);
  viewsNow.current = views;
  /** The Studio was expanded with the key, so the focus follows it there. */
  const wantsFocus = useRef(false);
  const isBusy = useRef(false);
  const isSending = useRef(false);
  const change = (discussionId: string, next: StudioView) => setViews((current) => ({ ...current, [viewId(discussionId)]: { ...current[viewId(discussionId)], notice: undefined, ...next } }));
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
  /** Several changes can follow each other before anything is drawn again. */
  const update = (discussionId: string, next: (view: StudioView) => StudioView) => setViews((current) => {
    const id = viewId(discussionId);
    return { ...current, [id]: { ...current[id], ...next(current[id] ?? {}) } };
  });
  const isOpen = (discussionId: string) => panes.isOpen(discussionId, "studio");
  const show = (discussionId: string, view: StudioView) => {
    // A review from the last time would lead away from what someone asked for now.
    change(discussionId, { ...(!isOpen(discussionId) && { tour: undefined }), ...view });
    panes.show(discussionId, { type: "studio" });
  };
  /** It opens with the first open question, and otherwise where it was left. */
  const prepare = (discussionId: string) => {
    const { designs: all } = useWorkspaceStore.getState().workspace!;
    const [designs, view] = [designsOf(all, discussionId), viewsNow.current[viewId(discussionId)] ?? {}];
    const model = mapOf(designs, view);
    const first = firstQuestion(reviewItems(model, designs, view), new Set(view.skipped));
    change(discussionId, { tour: undefined, ...(first && { screen: "map" }) });
    setWanted(first && { discussionId, screenId: first.screenId, opensWith: "question" });
  };
  const isWide = (discussionId: string) => isOpen(discussionId) && views[viewId(discussionId)]?.isWide === true;
  /** Writing goes on in the message. */
  const focusMessage = (discussionId: string) => setCursor({ discussionId, at: Number.MAX_SAFE_INTEGER });
  /** Back from the expanded Studio. Without room for both, the Studio closes. */
  const showConversation = (discussionId: string) => {
    if (hasRoomBeside()) update(discussionId, () => ({ isWide: false }));
    else panes.close(discussionId);
  };
  const talk = (discussionId: string) => {
    showConversation(discussionId);
    focusMessage(discussionId);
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
    const snapshot = await window.octave.getWorkspace({ ...agentsOnly, opened: [discussionId] });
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
    const receiver = receiverIn(await window.octave.getWorkspace(agentsOnly), discussionId);
    if (!receiver) return "Choose a model to send.";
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
    show: (revisionId, discussionId) => {
      const { designs } = useWorkspaceStore.getState().workspace!;
      const revision = designs.revisions.find(({ id }) => id === revisionId);
      if (revision) open(revision);
      else show(discussionId, {});
    },
    send: sendComment,
  });
  const notes = useStopNotes({ comments: designComments, threadOf: viewId });
  /** On the map when it is there, and otherwise as it was. */
  const open = (revision: DesignRevision, replyRunId?: string) => {
    const { discussionId } = revision;
    const designs = designsOf(useWorkspaceStore.getState().workspace!.designs, discussionId);
    const view = views[viewId(discussionId)] ?? {};
    const screen = mapOf(designs, view).screenOf(revision.id);
    const isAside = screen?.aside.some(({ id }) => id === revision.id);
    if (!hasMap(designs) || !screen || !(isAside || versionsOf(screen).some(({ id }) => id === revision.id))) return show(discussionId, { revisionId: revision.id, replyRunId, screen: "revision" });
    show(discussionId, { screen: "map", replyRunId, ...(isAside && { unfolded: { ...view.unfolded, [screen.id]: revision.id } }) });
    setWanted({ discussionId, screenId: screen.id, revisionId: revision.id, ...(!isOpen(discussionId) && { opensWith: "screen" }) });
  };
  const add = async (discussionId: string, html: string, place: DesignPlace) => {
    const result = await window.octave.designs.add({ revisionId: `design-${crypto.randomUUID()}`, discussionId, title: designTitle(html), html, source: { kind: "paste" }, place }).catch(() => undefined);
    return result?.status === "accepted" ? result.revisionId : undefined;
  };

  /** What the next message is about. */
  const selectedIn = (designs: Designs, discussionId: string): Selected | undefined => {
    if (!isOpen(discussionId)) return undefined;
    const view = views[viewId(discussionId)] ?? {};
    // A full review is about many screens.
    const { selected } = lookAt(designs, view.tour && !view.tour.isAuto ? { ...view, focus: undefined } : view, mapOf(designs, view));
    return selected && { revision: selected, design: { label: designs.label(selected), title: selected.title, path: selected.studio?.path ?? null } };
  };
  /** What was answered and chosen in the Studio, and goes out with the next message. */
  const linesOf = (designs: Designs, discussionId: string) => {
    const view = views[viewId(discussionId)] ?? {};
    return replyLines(mapOf(designs, view), designs, view);
  };
  /** Everything that waits in the Studio, with whatever is still being written. A string says why that did not work. */
  const collect = async (discussionId: string): Promise<StudioReply | string> => {
    const id = viewId(discussionId);
    const [isKept, areSaved] = [await comments.keep(discussionId), await notes.flush(discussionId)];
    if (!isKept || !areSaved) return "A comment in the Studio was not saved, so nothing was sent. Try again.";
    const workspace = useWorkspaceStore.getState().workspace!;
    const designs = designsOf(workspace.designs, discussionId);
    const sent = viewsNow.current[id] ?? {};
    const model = mapOf(designs, sent);
    return {
      text: replyText(replyLines(model, designs, sent)),
      comments: workspace.designComments.filter((comment) => comment.discussionId === id),
      accepted: async () => {
        // What was chosen while the message was on its way belongs to the next one.
        const without = <Value,>(now: Readonly<Record<string, Value | undefined>> = {}, before: Readonly<Record<string, Value | undefined>> = {}) => Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== undefined && before[key] !== value));
        update(discussionId, ({ answers, picks, drafts }) => ({ answers: without(answers, sent.answers), picks: without(picks, sent.picks), drafts: without(drafts, sent.drafts), tour: undefined, after: undefined }));
        const questions = Object.entries(sent.answers ?? {}).flatMap(([question, answer]) => (answer ? [question] : []));
        const failed: string[] = [];
        if (questions.length > 0 && (await window.octave.designs.answer(discussionId, questions).catch(() => undefined))?.status !== "accepted") failed.push("An answer");
        for (const [screenId, pick] of Object.entries(sent.picks ?? {})) {
          const screen = model.find(screenId);
          if (!pick || !screen) continue;
          const versions = versionsOf(screen).filter(({ isSetAside }) => !isSetAside);
          const chosen = versions.find((revision) => revision.id === pick.revisionId);
          if (!chosen) continue;
          // Whoever chose between them has seen them all.
          await window.octave.designs.review(versions.map(pageOf)).catch(() => undefined);
          if (designs.screens.find(({ id: own }) => own === screenId)?.current !== chosen) await window.octave.designs.organize(chosen.id, "try", "").catch(() => undefined);
          for (const other of leftOut(screen, pick, designs.approvedIds)) if ((await window.octave.designs.setAside(other.id, true).catch(() => undefined))?.status !== "accepted") failed.push(`${designs.label(other)}, which should be set aside,`);
        }
        if (failed.length > 0) problem(discussionId, `Your message was sent, but ${failed.join(" and ")} could not be saved.`);
      },
    };
  };
  /** Sends what waits in the Studio. The message in the conversation stays as it is. */
  const send = async (discussionId: string) => {
    if (isSending.current) return;
    isSending.current = true;
    try {
      const extra = await collect(discussionId);
      if (typeof extra === "string") return problem(discussionId, extra);
      if (extra.text === "" && extra.comments.length === 0) return;
      const threadId = viewId(discussionId);
      const receiver = receiverIn(await window.octave.getWorkspace(agentsOnly), threadId);
      if (!receiver) return problem(discussionId, "Nothing was sent. Choose a model in the conversation first.");
      const message = renderMessage(extra.text, [], [], extra.comments);
      const about = selectedIn(designsOf(useWorkspaceStore.getState().workspace!.designs, discussionId), discussionId);
      const text = about ? await withRevision(about.revision.id, about.design, message, receiver.agent.backendId, threadId) : message;
      if (text === undefined) return problem(discussionId, "The selected mockup could not be read, so nothing was sent. Try again.");
      if (text.length > maxMessageLength) return problem(discussionId, "Too long to send. Shorten or remove a comment.");
      const failure = await receiver.deliver(`studio ${threadId}`, text, { text: "", returned: extra.text, commentIds: extra.comments.map(({ id }) => id) });
      if (failure) return problem(discussionId, failure);
      update(discussionId, () => ({ notice: undefined }));
      await extra.accepted();
    } catch {
      problem(discussionId, "Nothing was sent. Everything is still here, so you can try again.");
    } finally {
      isSending.current = false;
    }
  };

  return {
    view: (discussionId: string): StudioView => views[viewId(discussionId)] ?? {},
    isOpen,
    isWide,
    close: panes.close,
    toggle: (discussionId: string) => {
      if (!isOpen(discussionId)) prepare(discussionId);
      panes.toggle(discussionId, "studio");
    },
    /** The discussion or thread that gets what is said here. */
    threadOf: viewId,
    /** From the button in the expanded Studio. */
    talk,
    /** From the key. It also opens the Studio. */
    toggleWide: (discussionId: string) => {
      if (isWide(discussionId)) return talk(discussionId);
      if (!isOpen(discussionId)) {
        prepare(discussionId);
        panes.show(discussionId, { type: "studio" });
      }
      wantsFocus.current = true;
      update(discussionId, () => ({ isWide: true }));
    },
    wantsFocus,
    heard,
    hear: (threadId: string, runId: string | undefined) => setHeard((current) => (threadId in current && current[threadId] === runId ? current : { ...current, [threadId]: runId })),
    waiting: (designs: Designs, discussionId: string): Waiting => {
      const lines = linesOf(designs, discussionId);
      const own = designComments?.filter((comment) => comment.discussionId === viewId(discussionId)) ?? [];
      return { lines, comments: own, count: lines.length + own.length + notes.unsaved(discussionId) };
    },
    send,
    selected: selectedIn,
    /** The message with the selected revision in front. A page without a file goes along once for each agent. Undefined when it could not be read. */
    withSelected: ({ revision, design }: Selected, message: string, backendId: string) => withRevision(revision.id, design, message, backendId, viewId(revision.discussionId)),
    /** Shows a revision in focused mode, as it was, whatever came after it. */
    showRevision: (revision: DesignRevision, replyRunId?: string) => show(revision.discussionId, { revisionId: revision.id, replyRunId, screen: "revision" }),
    open,
    /** The screen itself, wherever the person is now. */
    reveal: (discussionId: string, screenId: string) => {
      show(discussionId, { screen: "map" });
      setWanted({ discussionId, screenId });
    },
    reviewScreen: (discussionId: string, screenId: string) => {
      change(discussionId, { screen: "map" });
      setWanted({ discussionId, screenId, opensWith: "question" });
    },
    showMap: (discussionId: string) => change(discussionId, { screen: "map" }),
    update,
    wanted,
    want: (discussionId: string, screenId: string, revisionId: string) => setWanted({ discussionId, screenId, revisionId }),
    /** Back on the map, where a mockup that was just set aside is small now. */
    showAside: ({ discussionId, id: revisionId }: DesignRevision, screenId: string) => {
      change(discussionId, { screen: "map" });
      setWanted({ discussionId, screenId, revisionId, isAside: true });
    },
    focusMessage,
    clearWanted: () => setWanted(undefined),
    /** Where each discussion looked at its map, until the window reloads. */
    cameras,
    notes,
    sendNote: async (discussionId: string, place?: NotePlace) => {
      if (isSending.current) return;
      const thread = viewId(discussionId);
      const words = viewsNow.current[thread]?.generalNote;
      isSending.current = true;
      const failed = "Nothing was sent. Your note is here to try again.";
      try {
        if (place) {
          const comment = await notes.saveOne(place);
          if (!comment || !await sendComment(thread, comment.id)) return problem(discussionId, failed);
        } else {
          if (!words?.trim()) return;
          const receiver = receiverIn(await window.octave.getWorkspace(agentsOnly), thread);
          if (!receiver) return problem(discussionId, "Choose a model in the conversation first.");
          const failure = await receiver.deliver(`general ${thread}`, words.trim(), { text: "", returned: words, commentIds: [] });
          if (failure) return problem(discussionId, failure);
          update(discussionId, (now) => now.generalNote === words ? { generalNote: undefined } : {});
        }
        update(discussionId, () => ({ notice: undefined }));
      } catch {
        problem(discussionId, failed);
      } finally {
        isSending.current = false;
      }
    },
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
      return result?.status === "accepted";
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
    /** What was chosen since the window loaded. */
    questionPane,
    saveQuestionPane: (side: QuestionPaneSide, size: number) => {
      setQuestionPane((current) => ({ ...current, [side]: size }));
      return window.octave.designs.saveQuestionPane(side, size);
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
    /** The copy becomes the current revision. */
    branch: (from: DesignRevision) =>
      once(async () => {
        const result = await window.octave.designs.branch(`design-${crypto.randomUUID()}`, from.id).catch(() => undefined);
        if (result?.status !== "accepted") return problem(from.discussionId, "The new direction was not saved. Try again.");
        change(from.discussionId, { revisionId: result.revisionId, screen: "revision" });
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
        // It is sent from the message, so that has to be in sight.
        if (isWide(discussionId)) showConversation(discussionId);
        return text;
      }).catch(() => problem(discussionId, "Your message could not be read. Try again."));
    },
    lines: linesOf,
    dropLine: (discussionId: string, key: string) => update(discussionId, ({ answers, picks, drafts }) => {
      const [kind, id] = [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
      return kind === "answer" ? { answers: { ...answers, [id]: undefined } } : kind === "pick" ? { picks: { ...picks, [id]: undefined } } : { drafts: { ...drafts, [id]: undefined } };
    }),
    collect,
    comments,
    tweaks,
    cursor,
    clearCursor: () => setCursor(undefined),
  };
}

export type StudioControl = ReturnType<typeof useStudio>;
