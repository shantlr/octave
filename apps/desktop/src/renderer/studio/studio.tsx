import { useShortcuts } from "../ui/keys.ts";
import { maxDesignLength, studioWidths, type DesignComment, type DesignPlace, type DesignRevision, type Discussion, type WorkspaceSnapshot } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CommentLayer } from "./comment-layer.tsx";
import { Icon, Menu, PaneDialog } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { StudioScope } from "./canvas-keys.ts";
import { Canvas } from "./canvas.tsx";
import { pastedHtml } from "./fenced-html.ts";
import { Preview } from "./preview.tsx";
import { CanvasButton, CloseButton, type ScreenProps } from "./studio-parts.tsx";
import { designsOf } from "./studio-state.ts";
import type { StudioControl, Viewport } from "./use-studio.ts";

/** The conversation stays wide enough to read and write in. The styles keep to the same number. */
const conversationWidth = 320;

interface StudioProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  control: StudioControl;
  coreStopped: boolean;
}

/** Mockups beside their discussion. */
export function Studio({ discussion: { id }, workspace, control, coreStopped }: StudioProps) {
  const pane = useRef<HTMLElement>(null);
  const [modal, setModal] = useState(false);
  const shell = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = shell.current!;
    const app = dialog.parentElement!;
    const conversation = app.querySelector<HTMLElement>(".conversation")!;
    const escape = (event: MessageEvent) => {
      if (!dialog.open || event.data !== "studio-escape") return;
      const frame = dialog.querySelector("iframe");
      if (frame && frame === document.activeElement && event.source === frame.contentWindow) dialog.requestClose();
    };
    window.addEventListener("message", escape);
    // Measure the entire content area independently of the current split.
    const layout = () => {
      const room = app.getBoundingClientRect().right - conversation.getBoundingClientRect().left;
      setModal(room < 800);
      if (room < 800) {
        if (!dialog.open) {
          dialog.role = "dialog";
          dialog.showModal();
        }
      } else {
        if (dialog.open) dialog.close();
        dialog.role = "group";
      }
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(app);
    observer.observe(conversation);
    observer.observe(app.querySelector(".sidebar")!);
    return () => {
      window.removeEventListener("message", escape);
      observer.disconnect();
      dialog.close();
    };
  }, []);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize Design Studio",
    initial: control.paneWidth ?? workspace.designs.paneWidth,
    limits: studioWidths,
    side: "right",
    save: control.savePaneWidth,
    room: () => pane.current!.offsetWidth + shell.current!.parentElement!.querySelector<HTMLElement>(".conversation")!.offsetWidth - conversationWidth,
  });
  const designs = useMemo(() => designsOf(workspace.designs, id), [workspace.designs, id]);
  const invalid = workspace.designs.invalidStudioPaths?.[id];
  const view = control.view(id);
  const base = designs.find(view.revisionId) ?? designs.newest;
  const screen = view.screen === "paste" || !base ? view.screen : (view.screen ?? (designs.directions.length > 1 ? "canvas" : "revision"));
  const shared: ScreenProps = { discussionId: id, designs, base, control, disabled: coreStopped };
  const comments = useMemo(() => workspace.designComments.filter(({ discussionId }) => discussionId === id), [workspace.designComments, id]);
  /** The composer decides whether and what it sends, as with its own button. */
  const sendDraft = () => shell.current!.parentElement!.querySelector<HTMLFormElement>(".composer")?.requestSubmit();
  const toggleCanvas = () => {
    if (!base || screen === "paste") return false;
    if (screen === "canvas") control.showRevision(id);
    else control.showCanvas(id);
    return true;
  };
  const scope = modal ? shell : "workspace";
  useShortcuts(scope, screen !== "canvas" && base && screen !== "paste" ? [{ key: "v", run: toggleCanvas }] : []);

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
    <PaneDialog ref={shell} className="studio-shell" label="Studio" onClose={() => control.close(id)}>
      <StudioScope value={scope}>
        <div className="divider studio-divider" {...dividerProps} />
        <aside ref={pane} className="studio" aria-label="Design Studio" style={{ width }} onKeyDown={ignoreHeldEnter}>
          {screen === "paste" ? <Paste {...shared} pasted={view.pasted ?? ""} /> : !base ? <Start {...shared} /> : screen === "canvas" ? <Canvas {...shared} base={base} wantsFocus={canvasWantsFocus} onBack={toggleCanvas} /> : <Revision {...shared} revision={base} comments={comments} onCanvas={toggleCanvas} onSend={sendDraft} />}
          {!!invalid?.length && <p className="studio-notice" role="alert">Couldn’t load {invalid.join(", ")}. Check design.json, its parent and the referenced files.</p>}
          {view.notice && (
            <p className="studio-notice" role={view.notice.isProblem ? "alert" : "status"}>
              {view.notice.text}
            </p>
          )}
        </aside>
      </StudioScope>
    </PaneDialog>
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
  const needsPage = comments.some(({ revisionId }) => revisionId === revision.id) && control.needsPage(revision);
  const label = designs.label(revision);
  const direction = designs.directionOf(revision);
  const newest = direction.revisions.at(-1)!;
  const parent = designs.find(revision.parentId ?? undefined);
  const isApproved = designs.approvedId === revision.id;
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
              <small>{[other === newest && "newest", other.id === designs.approvedId && "approved"].filter(Boolean).join(", ")}</small>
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
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <Preview digest={revision.studio?.digest} revisionId={revision.id} title={`Preview of ${label}`} viewport={control.viewport} isReadable={isCommenting} layer={(view) => <CommentLayer key={`comments ${revision.id}`} {...view} revision={revision} comments={comments} control={control.comments} disabled={disabled} onSend={onSend} />}>
        {(design) => (
          <div className="studio-facts">
            <span>
              {[
                isUnusual && (revision.source.kind === "branch" ? `Starts as a copy of ${designs.label(parent)}.` : `Made from ${designs.label(parent)}.`),
                design && missingText(design),
              ]
                .filter(Boolean)
                .join(" ")}
            </span>
            {needsPage ? (
              <button type="button" className="quiet" disabled={disabled} title="The agent does not have this page yet, only the parts with a comment" onClick={() => void control.ask(discussionId, revision)}>
                Add the page to your message
              </button>
            ) : isCommenting && <small>Click an element. ↑ ↓ select around or inside it. Esc ends.</small>}
            {newest !== revision && (
              <button type="button" className="quiet" onClick={() => control.open(newest)}>
                Go to {designs.label(newest)}, the newest
              </button>
            )}
          </div>
        )}
      </Preview>
      <footer>
        <button type="button" className="outline" disabled={disabled} title="Writes a request into your message" onClick={() => void control.ask(discussionId, revision)}>
          Ask for changes
        </button>
        <button type="button" className="outline" disabled={disabled} title={`Start another direction from ${label}`} onClick={() => void control.branch(revision)}>
          Branch
        </button>
        <button type="button" className="outline" title={`Save ${label} as one HTML file`} disabled={disabled} onClick={() => void control.exportHtml(revision, label)}>
          Export
        </button>
        <button type="button" className="primary" disabled={disabled || isApproved} onClick={() => void control.approve(revision)}>
          {isApproved ? `${label} is approved` : `Approve ${label}`}
        </button>
      </footer>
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
