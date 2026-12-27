import { documentText, includedDecisions, maxBriefLength, type Brief, type BriefResults, type BriefUpdate, type DesignRevision, type Discussion, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommenting } from "../comments.tsx";
import { Icon } from "../controls.tsx";
import { commentsOf } from "../draft-message.ts";
import { currentHandoff } from "../handoff/current.ts";
import { DesignPicture } from "../handoff/design-choice.tsx";
import { conflictText, saveDocument } from "../handoff/save-document.ts";
import { Markdown } from "../markdown.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { formatAge } from "../quota-text.ts";
import { useResizableWidth } from "../resize.ts";
import { isSendShortcut, sendKey } from "../shortcuts.ts";
import type { StudioControl } from "../studio/use-studio.ts";
import type { BriefControl } from "./use-brief.ts";
import "./brief.css";

const widths = { min: 350, max: 1100 };
/** The conversation stays wide enough to read and write in, as beside the Studio. */
const conversationWidth = 320;

interface BriefPaneProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  control: BriefControl;
  studio: StudioControl;
  panes: DiscussionPanes;
  coreStopped: boolean;
  onBrief: (brief: Brief) => void;
  onHandoff: () => void;
}

/** The brief that the agent maintains, beside its discussion. The person reads, comments and edits. Approval has its own dialog. */
export function BriefPane({ discussion, workspace, control, studio, panes, coreStopped, onBrief, onHandoff }: BriefPaneProps) {
  const { id } = discussion;
  const pane = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize brief",
    initial: panes.briefWidth ?? Math.max(widths.min, Math.round(window.innerWidth * 0.4)),
    limits: widths,
    side: "right",
    save: (next) => Promise.resolve(panes.setBriefWidth(next)),
    room: () => pane.current!.offsetWidth + pane.current!.parentElement!.querySelector<HTMLElement>(".conversation")!.offsetWidth - conversationWidth,
  });
  const { brief, approved, designs, updates, lastRevision, isApproved } = currentHandoff(workspace, discussion);
  const { updateId, edit, wanted } = control.view(id);
  const text = documentText(brief);
  const last = updates.at(-1);
  const lastByAgent = last?.author === "agent" && !last.isFirst ? last : undefined;
  const shown = edit ? undefined : updates.find((update) => update.id === updateId);
  const changes = useChanges(shown);
  /** An older change shows the text as it was then, and the comments belong to the text of today. */
  const isPast = shown !== undefined && shown !== last;
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });

  const comments = useMemo(() => commentsOf(workspace, id), [workspace.comments, workspace.entries.length, id]);
  const own = useMemo(() => comments.filter(({ entryId }) => entryId === null), [comments]);
  const commenting = useCommenting({
    surface: "brief", discussionId: id, comments: own, message: control.message, coreStopped,
    thread: { ref: page, older: null, loadOlder: () => Promise.resolve(false), hold: () => {}, scrollTo: (top) => page.current!.scrollTo({ top }) },
  });
  const noteProblem = commenting.submission.reason ?? "";
  const { setNoteProblem, change } = control;
  useLayoutEffect(() => {
    setNoteProblem(noteProblem);
    return () => setNoteProblem("");
  }, [noteProblem, setNoteProblem]);
  useEffect(() => {
    if (!wanted) return;
    change(id, { wanted: undefined });
    commenting.reveal(wanted);
  }, [wanted]);

  const [saving, setSaving] = useState(false);
  const isLocked = coreStopped || saving;
  const save = async () => {
    if (!edit || isLocked) return;
    setSaving(true);
    const result = await saveDocument(id, brief, edit.text, edit.agentVersion);
    setSaving(false);
    if (result.status === "saved") {
      onBrief(result.brief);
      change(id, { edit: undefined, updateId: undefined });
    } else change(id, { edit: { ...edit, ...(result.status === "conflict" ? { agentVersion: result.agentVersion, problem: conflictText } : { problem: result.problem }) } });
  };

  const canHandOff = text !== "" && !edit && !coreStopped;
  const handOff = useRef(onHandoff);
  handOff.current = onHandoff;
  useEffect(() => {
    if (!canHandOff) return;
    const press = (event: globalThis.KeyboardEvent) => {
      const isElsewhere = event.target instanceof Element && event.target.closest("textarea, input, select, dialog, [contenteditable]");
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.repeat || event.defaultPrevented || isElsewhere || document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      handOff.current();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [canHandOff]);

  const state = isPast ? `As of ${new Date(shown.updatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`
    : isApproved ? `Ready ${lastRevision!.number} · Approved`
    : `Draft${lastRevision ? `, changed since Ready ${lastRevision.number}` : ""}`;

  return (
    <>
      <div className="divider" {...dividerProps} />
      <aside ref={pane} className="brief-pane" aria-label="Brief" style={{ width }}>
        <header>
          <h2>Brief</h2>
          {isPast && <button type="button" className="quiet" onClick={() => change(id, { updateId: undefined })}>Show current</button>}
          {!isPast && lastByAgent && <button type="button" className="quiet" aria-pressed={shown !== undefined} disabled={edit !== undefined} onClick={() => change(id, { updateId: shown ? undefined : lastByAgent.id })}>Changes</button>}
          {edit && <button type="button" className="quiet" disabled={saving} onClick={() => change(id, { edit: undefined })}>Cancel</button>}
          {!isPast && (
            <button type="button" className="quiet" disabled={isLocked || (edit !== undefined && !edit.text.trim())} onClick={() => (edit ? void save() : change(id, { updateId: undefined, edit: { text, agentVersion: brief.agentVersion, problem: "" } }))}>
              {edit ? (saving ? "Saving…" : "Save") : "Edit"}
            </button>
          )}
          <button type="button" className="quiet" aria-label="Close brief" title="Close brief" onClick={() => control.close(id)}><Icon name="close" /></button>
        </header>
        <div className="brief-page" ref={page} role="region" aria-label="Brief text" tabIndex={0} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
          <div className="brief-column">
            {edit ? (
              <>
                {edit.problem && <p className="problem" role="alert">{edit.problem}</p>}
                <textarea
                  aria-label="Edit brief"
                  autoFocus
                  readOnly={isLocked}
                  maxLength={maxBriefLength}
                  value={edit.text}
                  onChange={({ target }) => change(id, { edit: { ...edit, text: target.value } })}
                  onKeyDown={(event) => {
                    if (!isSendShortcut(event)) return;
                    event.preventDefault();
                    if (!event.repeat && edit.text.trim()) void save();
                  }}
                />
              </>
            ) : text === "" ? (
              <div className="brief-empty">
                <h1>No brief yet</h1>
                <p>The agent writes it here once your use case and direction are clear, and updates it as you decide more.</p>
                <p>Say “start the brief” to have it now, or “let’s keep exploring” to wait.</p>
              </div>
            ) : (
              <>
                <small>{state}{!isPast && last && <> · {last.author === "user" ? "Edited by you" : <>Updated <Age time={last.updatedAt} /></>}</>}</small>
                {!isPast && <small>Select text to comment</small>}
                <h1>{discussion.title}</h1>
                {isPast ? (
                  changes?.status === "loaded" ? <div inert className="brief-past"><Markdown text={changes.text} entryId={null} comments={undefined} before={changes.before} /></div>
                  : changes && <p className="problem" role="alert">This change could not be loaded. Close the brief and try again.</p>
                ) : <Markdown text={text} entryId={null} comments={own} before={changes?.status === "loaded" ? changes.before : undefined} />}
                {!isPast && decisions.length > 0 && (
                  <section aria-label="Decisions" className="brief-decisions">
                    <h2>Decisions</h2>
                    <ul>{decisions.map(({ id: decisionId, text: words, rationale }) => <li key={decisionId}>{words}{rationale && ` · ${rationale}`}</li>)}</ul>
                  </section>
                )}
                {!isPast && approved && <Design revision={approved} label={designs.label(approved)} onOpen={() => studio.open(approved)} />}
              </>
            )}
            {commenting.note}
          </div>
        </div>
        {text !== "" && (
          <footer>
            {comments.length > 0 ? (
              <button type="button" className="quiet pending" title="Go to your message" onClick={() => control.message.current?.focus()}>{comments.length} {comments.length === 1 ? "comment" : "comments"} in your message</button>
            ) : <span>{approved && "1 design included"}</span>}
            <button type="button" className="primary" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={!canHandOff} onClick={onHandoff}>
              Review handoff <kbd aria-hidden>{sendKey}</kbd>
            </button>
          </footer>
        )}
      </aside>
    </>
  );
}

/** The text before and after one change. Undefined until it is there. */
function useChanges(update: BriefUpdate | undefined) {
  const [loaded, setLoaded] = useState<{ id: string; result: BriefResults["brief.changes"] | { status: "failed" } }>();
  const updateId = update?.id;
  useEffect(() => {
    if (updateId === undefined) return;
    let isCurrent = true;
    window.octave.briefs.changes(updateId).catch(() => ({ status: "failed" as const })).then((result) => isCurrent && setLoaded({ id: updateId, result }));
    return () => {
      isCurrent = false;
    };
    // The same change grows while its agent works.
  }, [updateId, update?.updatedAt]);
  return loaded?.id === updateId ? loaded?.result : undefined;
}

function Age({ time }: { time: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [time]);
  return formatAge(Date.parse(time), Math.max(now, Date.parse(time)));
}

function Design({ revision, label, onOpen }: { revision: DesignRevision; label: string; onOpen: () => void }) {
  return (
    <button type="button" className="brief-design-row" title="Open in Design Studio" onClick={onOpen}>
      <DesignPicture revision={revision} />
      <span><strong>{revision.title}</strong><small>Studio · {label}</small></span>
      <small><Icon name="check" /> Approved</small>
    </button>
  );
}
