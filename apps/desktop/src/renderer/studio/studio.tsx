import { useWorkspaceFields } from "../workspace.ts";
import { useShortcuts } from "../ui/keys.ts";
import { maxDesignLength, studioWidths, type DesignComment, type DesignPlace, type DesignRevision, type Discussion } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CommentLayer } from "./comment-layer.tsx";
import { Icon, Menu } from "../controls.tsx";
import { isOver, RightPane } from "../right-pane.tsx";
import { Canvas } from "./canvas.tsx";
import { pastedHtml } from "./fenced-html.ts";
import { Preview } from "./preview.tsx";
import { CanvasButton, CloseButton, type ScreenProps } from "./studio-parts.tsx";
import { designsOf, lookAt } from "./studio-state.ts";
import type { StudioControl, Viewport } from "./use-studio.ts";

interface StudioProps {
  discussion: Discussion;
  control: StudioControl;
  coreStopped: boolean;
}

/** Mockups beside their discussion. */
export function Studio({ discussion: { id }, control, coreStopped }: StudioProps) {
  const workspace = useWorkspaceFields(({ designs, designComments }) => ({ designs, designComments }));
  const pane = useRef<HTMLElement>(null);
  const close = useEffectEvent(() => control.close(id));
  useEffect(() => {
    // A page in its sandbox keeps its keys to itself.
    const escape = (event: MessageEvent) => {
      if (event.data !== "studio-escape" || !isOver(pane.current!)) return;
      const frame = pane.current!.querySelector("iframe");
      if (frame && frame === document.activeElement && event.source === frame.contentWindow) close();
    };
    window.addEventListener("message", escape);
    return () => window.removeEventListener("message", escape);
  }, []);
  const designs = useMemo(() => designsOf(workspace.designs, id), [workspace.designs, id]);
  const invalid = workspace.designs.invalidStudioPaths?.[id];
  const view = control.view(id);
  const { base, screen } = lookAt(designs, view);
  const shared: ScreenProps = { discussionId: id, designs, base, control, disabled: coreStopped };
  const comments = useMemo(() => workspace.designComments.filter(({ discussionId }) => discussionId === id), [workspace.designComments, id]);
  /** The composer decides whether and what it sends, as with its own button. */
  const sendDraft = () => pane.current!.closest(".stage")!.querySelector<HTMLFormElement>(".composer")?.requestSubmit();
  const toggleCanvas = () => {
    if (!base || screen === "paste") return false;
    if (screen === "canvas") control.showRevision(id);
    else control.showCanvas(id);
    return true;
  };
  useShortcuts("workspace", screen !== "canvas" && base && screen !== "paste" ? [{ key: "v", run: toggleCanvas }] : []);

  // The button that had the focus goes away with its screen. Without this, the keyboard would start again at the top of the window.
  const lastScreen = useRef(screen);
  /** The canvas takes the focus itself, once its cards are in place. */
  const canvasWantsFocus = useRef(false);
  useLayoutEffect(() => {
    const [from, isChanged] = [lastScreen.current, lastScreen.current !== screen];
    lastScreen.current = screen;
    canvasWantsFocus.current = isChanged && screen === "canvas";
    if (isChanged && from === "canvas" && document.activeElement === document.body) pane.current!.querySelector<HTMLElement>(".canvas-toggle")?.focus();
  }, [screen]);

  return (
    <RightPane ref={pane} className="studio" label="Design Studio" resizeLabel="Resize Design Studio" initialWidth={control.paneWidth ?? workspace.designs.paneWidth} limits={studioWidths} onWidth={control.savePaneWidth} onClose={() => control.close(id)} onKeyDown={ignoreHeldEnter}>
      {screen === "paste" ? <Paste {...shared} pasted={view.pasted ?? ""} /> : !base ? <Start {...shared} /> : screen === "canvas" ? <Canvas {...shared} base={base} wantsFocus={canvasWantsFocus} onBack={toggleCanvas} /> : <Revision {...shared} revision={base} comments={comments} onCanvas={toggleCanvas} onSend={sendDraft} />}
      {!!invalid?.length && <p className="studio-notice" role="alert">Couldn’t load {invalid.join(", ")}. Check design.json, its parent and the referenced files.</p>}
      {view.notice && (
        <p className="studio-notice" role={view.notice.isProblem ? "alert" : "status"}>
          {view.notice.text}
        </p>
      )}
    </RightPane>
  );
}

/** A held Enter clicks again and again. The focus moves on with the canvas, so the next click would land on something else. */
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat && event.target instanceof HTMLButtonElement) event.preventDefault();
}

function Start({ discussionId, control, disabled }: ScreenProps) {
  return (
    <>
      <header>
        <h2>Design Studio</h2>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <div className="studio-start">
        <p>Ask the agent of this discussion for a mockup, or paste HTML that you have. No repository is needed.</p>
        <button type="button" className="primary" disabled={disabled} onClick={() => void control.ask(discussionId, { type: "mockup" })}>
          Ask for a mockup
        </button>
        <button type="button" className="outline" disabled={disabled} onClick={() => void control.ask(discussionId, { type: "directions" })}>
          Ask for three directions
        </button>
        <button type="button" className="outline" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
          Paste HTML
        </button>
        <small>A request goes into your message, and you send it. Workspace designs appear here automatically.</small>
      </div>
    </>
  );
}

const viewportNames: Record<Viewport, { name: string; title: string }> = {
  pane: { name: "Pane", title: "As wide as this pane" },
  desktop: { name: "Desktop", title: "1280 pixels wide, made smaller to fit" },
  phone: { name: "Phone", title: "390 pixels wide" },
};

function Revision({ discussionId, designs, revision, control, disabled, comments, onCanvas, onSend }: ScreenProps & { revision: DesignRevision; comments: DesignComment[]; onCanvas: () => void; onSend: () => void }) {
  const isCommenting = control.comments.isOn(discussionId) && !disabled;
  const label = designs.label(revision);
  const direction = designs.directionOf(revision);
  const newest = direction.revisions.at(-1)!;
  const parent = designs.find(revision.parentId ?? undefined);
  const isApproved = designs.approvedIds.has(revision.id);
  const group = designs.screens.find(s => s.options.includes(revision))!;
  const replaces = group.approved;
  // The number before it is what everyone expects, so only another parent is worth a word.
  const isUnusual = parent && (parent.directionId !== revision.directionId || parent.number !== revision.number - 1);

  return (
    <>
      <header>
        <Menu
          label={`${label}, revisions of direction ${direction.letter}`}
          className="outline revision-button"
          icon={
            <>
              {label} <Icon name="down" />
            </>
          }
        >
          {direction.revisions.toReversed().map((other) => (
            <button key={other.id} type="button" aria-current={other === revision} onClick={() => control.open(other)}>
              {designs.label(other)}
              <small>{[other === newest && "newest", designs.approvedIds.has(other.id) && "approved"].filter(Boolean).join(", ")}</small>
            </button>
          ))}
          <button type="button" className="apart" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
            Paste HTML…
          </button>
        </Menu>
        <h2 title={revision.title}>{revision.title}</h2>
        <div className="viewports" role="group" aria-label="Preview width">
          {(Object.keys(viewportNames) as Viewport[]).map((name) => (
            <button key={name} type="button" title={viewportNames[name].title} aria-pressed={control.viewport === name} onClick={() => control.setViewport(name)}>
              {viewportNames[name].name}
            </button>
          ))}
        </div>
        <button type="button" className="outline comment-toggle" aria-label="Comment" aria-pressed={isCommenting} aria-keyshortcuts="C" title="Comment on parts of the mockup (C)" disabled={disabled} onClick={() => control.comments.setOn(discussionId, !isCommenting)}>
          <Icon name="comment" /> <span>Comment</span>
        </button>
        <CanvasButton onClick={onCanvas} />
        <Menu label="More actions" className="quiet" icon={<Icon name="more" />}>
          {isApproved && <button type="button" disabled={disabled} onClick={() => void control.organize(revision, "remove")}>Remove {label} from selection</button>}
          {group.current !== revision && <button type="button" disabled={disabled} onClick={() => void control.organize(revision, "try")}>Try {label} in flow</button>}
          {group.id !== revision.directionId && <button type="button" disabled={disabled} onClick={() => void control.organize(revision, "group", revision.directionId)}>Make {label} a separate screen</button>}
          {designs.screens.filter(s => s !== group).map(s => <button key={s.id} type="button" disabled={disabled} onClick={() => void control.organize(revision, "group", s.id)}>Group with {designs.label(s.root)} · {s.root.title}</button>)}
          <button type="button" title={`Save ${label} as one HTML file`} disabled={disabled} onClick={() => void control.exportHtml(revision, label)}>
            Export
          </button>
        </Menu>
        <button type="button" className="primary approve" aria-label={isApproved ? `${label} is approved` : `Approve ${label}`} title={isApproved ? `${label} is approved` : `Approve ${label}`} disabled={disabled || isApproved} onClick={() => void control.approve(revision)}>
          {isApproved ? "Approved" : replaces ? `Replace ${designs.label(replaces)}` : "Approve"}
        </button>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <Preview studio={revision.studio} revisionId={revision.id} title={`Preview of ${label}`} viewport={control.viewport} isReadable={isCommenting} layer={(view) => <CommentLayer key={`comments ${revision.id}`} {...view} revision={revision} comments={comments} control={control.comments} disabled={disabled} onSend={onSend} />}>
        {(design) => {
          const facts = [
            isUnusual && (revision.source.kind === "branch" ? `Starts as a copy of ${designs.label(parent)}.` : `Made from ${designs.label(parent)}.`),
            design && missingText(design),
          ].filter(Boolean);
          if (facts.length === 0 && !isCommenting && newest === revision) return null;
          return (
            <div className="studio-facts">
              <span>{facts.join(" ")}</span>
              {isCommenting && <small>Click an element. ↑ ↓ select around or inside it. Esc ends.</small>}
              {newest !== revision && (
                <button type="button" className="quiet" onClick={() => control.open(newest)}>
                  Go to {designs.label(newest)}, the newest
                </button>
              )}
            </div>
          );
        }}
      </Preview>
    </>
  );
}

function missingText({ scripts, files }: { scripts: number; files: number }) {
  const parts = [scripts > 0 && (scripts === 1 ? "1 script" : `${scripts} scripts`), files > 0 && (files === 1 ? "1 outside file" : `${files} outside files`)].filter(Boolean);
  return parts.length === 0 ? "" : `Left out ${parts.join(" and ")}.`;
}

function Paste({ discussionId, designs, base, control, disabled, pasted }: ScreenProps & { pasted: string }) {
  const [type, setType] = useState<DesignPlace["type"]>(base ? "iterate" : "separate");
  const html = pastedHtml(pasted);
  const isTooLong = pasted.length > maxDesignLength;
  const label = base && designs.label(base);
  const choices: [DesignPlace["type"], string][] = base
    ? [
        ["iterate", `Next revision, ${designs.nextLabel(base)}`],
        ["branch", `New direction from ${label}`],
        ["separate", "New direction on its own"],
      ]
    : [];

  return (
    <form
      className="paste"
      onSubmit={(event) => {
        event.preventDefault();
        if (html === undefined || isTooLong) return;
        void control.paste(discussionId, html, type === "separate" || !base ? { type: "separate" } : { type, baseId: base.id });
      }}
    >
      <header>
        <h2>Paste HTML</h2>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <textarea aria-label="HTML" autoFocus spellCheck={false} placeholder="<!doctype html>…" value={pasted} disabled={disabled} onChange={({ target }) => control.setPasted(discussionId, target.value)} />
      {choices.length > 0 && (
        <fieldset aria-label="Where it goes">
          {choices.map(([value, name]) => (
            <label key={value}>
              <input type="radio" name="place" checked={type === value} onChange={() => setType(value)} /> {name}
            </label>
          ))}
        </fieldset>
      )}
      <footer>
        <span role="status">{isTooLong ? "This is too long. One million characters fit." : pasted.trim() !== "" && html === undefined ? "There are no HTML tags in this text." : "Scripts and outside files are left out."}</span>
        <button type="button" className="quiet" onClick={() => control.leavePaste(discussionId)}>
          Cancel
        </button>
        <button className="primary" disabled={disabled || html === undefined || isTooLong}>
          Open preview
        </button>
      </footer>
    </form>
  );
}
