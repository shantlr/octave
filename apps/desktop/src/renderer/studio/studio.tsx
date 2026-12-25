import { maxDesignLength, studioWidths, type DesignPlace, type DesignRevision, type Discussion, type WorkspaceSnapshot } from "@octave/contracts";
import { useMemo, useRef, useState } from "react";
import { Icon, Menu } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { pastedHtml } from "./fenced-html.ts";
import { Preview } from "./preview.tsx";
import { designsOf, type Designs } from "./studio-state.ts";
import type { StudioControl, Viewport } from "./use-studio.ts";

/** The conversation stays wide enough to read and write in. The styles keep to the same number. */
const conversationWidth = 320;

interface StudioProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  control: StudioControl;
  coreStopped: boolean;
}

interface ScreenProps {
  discussionId: string;
  designs: Designs;
  /** What the next revision continues from. */
  base: DesignRevision | undefined;
  control: StudioControl;
  disabled: boolean;
}

/** Mockups beside their discussion. */
export function Studio({ discussion: { id }, workspace, control, coreStopped }: StudioProps) {
  const pane = useRef<HTMLElement>(null);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize Design Studio",
    initial: control.paneWidth ?? workspace.designs.paneWidth,
    limits: studioWidths,
    side: "right",
    save: control.savePaneWidth,
    room: () => pane.current!.offsetWidth + pane.current!.parentElement!.querySelector<HTMLElement>(".conversation")!.offsetWidth - conversationWidth,
  });
  const designs = useMemo(() => designsOf(workspace.designs, id), [workspace.designs, id]);
  const view = control.view(id);
  const base = designs.find(view.revisionId) ?? designs.newest;
  const screen = view.screen === "paste" || !base ? view.screen : (view.screen ?? (designs.directions.length > 1 ? "directions" : "revision"));
  const shared: ScreenProps = { discussionId: id, designs, base, control, disabled: coreStopped };

  return (
    <>
      <div className="divider studio-divider" {...dividerProps} />
      <aside ref={pane} className="studio" aria-label="Design Studio" style={{ width }}>
        {screen === "paste" ? <Paste {...shared} pasted={view.pasted ?? ""} /> : !base ? <Start {...shared} /> : screen === "directions" ? <Directions {...shared} /> : <Revision {...shared} revision={base} />}
        {view.notice && (
          <p className="studio-notice" role={view.notice.isProblem ? "alert" : "status"}>
            {view.notice.text}
          </p>
        )}
      </aside>
    </>
  );
}

function CloseButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  return (
    <button type="button" className="quiet" aria-label="Close Design Studio" title="Close" onClick={() => control.toggle(discussionId)}>
      <Icon name="close" />
    </button>
  );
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
        <small>A request goes into your message, and you send it. When the reply is finished, open its design from there.</small>
      </div>
    </>
  );
}

function Directions({ discussionId, designs, base, control, disabled }: ScreenProps) {
  return (
    <>
      <header>
        <h2>Directions</h2>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <ul className="directions" aria-label="Directions">
        {designs.directions.map((direction) => {
          // The one that is being worked on stays where it was left. Others show their newest.
          const shown = base?.directionId === direction.id ? base : direction.revisions.at(-1)!;
          const approved = direction.revisions.find(({ id }) => id === designs.approvedId);
          const count = direction.revisions.length;
          return (
            <li key={direction.id}>
              <button type="button" aria-label={`Open ${designs.label(shown)}, ${shown.title}`} aria-current={shown === base} onClick={() => control.open(shown)}>
                <span className="thumbnail" inert>
                  <Preview revisionId={shown.id} title="" viewport="desktop" isThumbnail />
                </span>
                <span className="direction-name">
                  <strong>{designs.label(shown)}</strong> <span>{shown.title}</span>
                </span>
                <small>
                  {count === 1 ? "1 revision" : `${count} revisions`}
                  {direction.origin && ` · from ${designs.label(direction.origin)}`}
                  {approved && <b> · {designs.label(approved)} approved</b>}
                </small>
              </button>
            </li>
          );
        })}
      </ul>
      <footer>
        <button type="button" className="outline" disabled={disabled} onClick={() => void control.ask(discussionId, { type: "directions" })}>
          Ask for three directions
        </button>
        <button type="button" className="outline" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
          Paste HTML
        </button>
      </footer>
    </>
  );
}

const viewportNames: Record<Viewport, { name: string; title: string }> = {
  pane: { name: "Pane", title: "As wide as this pane" },
  desktop: { name: "Desktop", title: "1280 pixels wide, made smaller to fit" },
  phone: { name: "Phone", title: "390 pixels wide" },
};

function Revision({ discussionId, designs, revision, control, disabled }: ScreenProps & { revision: DesignRevision }) {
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
        <button type="button" className="quiet" aria-label="All directions" title="All directions" onClick={() => control.showDirections(discussionId)}>
          <Icon name="projects" />
        </button>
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
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <Preview revisionId={revision.id} title={`Preview of ${label}`} viewport={control.viewport}>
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
