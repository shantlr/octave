import { useWorkspaceFields } from "../workspace.ts";
import { useShortcuts } from "../ui/keys.ts";
import { Button } from "../ui/button.tsx";
import { Form } from "../ui/form.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { maxDesignLength, studioWidths, type DesignComment, type DesignPlace, type DesignRevision, type Discussion } from "@octave/contracts";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CommentLayer } from "./comment-layer.tsx";
import { Icon, Menu } from "../controls.tsx";
import { RightPane } from "../right-pane.tsx";
import { DeviceControl } from "./device-control.tsx";
import { AsideButton } from "./aside-button.tsx";
import { pastedHtml } from "./fenced-html.ts";
import { Preview } from "./preview.tsx";
import { CloseButton, ExpandButton, type ScreenProps } from "./studio-parts.tsx";
import { ConversationButton, SendWaiting } from "./wide-tools.tsx";
import { useQuestions, changeCount } from "./questions.tsx";
import { reviewItems } from "./map/review-items.ts";
import { mapOf } from "./map/map-model.ts";
import { ContextTag } from "./map/role-tag.tsx";
import { MapView } from "./map/map-view.tsx";
import { designsOf, hasMap, lookAt } from "./studio-state.ts";
import { TweakPalette } from "./tweak-palette.tsx";
import type { StudioControl } from "./use-studio.ts";
import { VersionTabs } from "./version-tabs.tsx";
import { WidthControl } from "./width-control.tsx";

interface StudioProps {
  discussion: Discussion;
  control: StudioControl;
  coreStopped: boolean;
}

/** Mockups beside their discussion. */
export function Studio({ discussion: { id }, control, coreStopped }: StudioProps) {
  const workspace = useWorkspaceFields(({ designs, designComments }) => ({ designs, designComments }));
  const pane = useRef<HTMLElement>(null);
  const designs = useMemo(() => designsOf(workspace.designs, id), [workspace.designs, id]);
  const invalid = workspace.designs.invalidStudioPaths?.[id];
  const view = control.view(id);
  const { base, screen } = lookAt(designs, view, mapOf(designs, view));
  const isWide = control.isWide(id);
  const shared: ScreenProps = { discussionId: id, designs, base, control, waiting: control.waiting(designs, id), disabled: coreStopped };
  /** The composer decides whether and what it sends, as with its own button. The expanded Studio has none. */
  const sendDraft = () => isWide ? control.send(id) : pane.current!.closest(".stage")!.querySelector<HTMLFormElement>(".composer")?.requestSubmit();
  const isAlone = !hasMap(designs);
  // Once it was there, the map stays behind the focused mode as it is, with everything that was done in its pages.
  const hadMap = useRef(false);
  if (screen === "map") hadMap.current = true;
  const backToMap = () => control.showMap(id);
  useShortcuts("workspace", screen === "revision" && (hadMap.current || !isAlone) ? [{ key: "v", run: backToMap }] : []);

  // The button that had the focus goes away with its screen. Without this, the keyboard would start again at the top of the window.
  const lastScreen = useRef(screen);
  /** The map takes the focus itself, once its screens are in place. */
  const mapWantsFocus = useRef(false);
  useLayoutEffect(() => {
    const [from, isChanged] = [lastScreen.current, lastScreen.current !== screen];
    lastScreen.current = screen;
    if (isChanged && from === "map" && document.activeElement === document.body) pane.current!.querySelector<HTMLElement>(".map-back")?.focus();
  }, [screen]);
  if (lastScreen.current !== screen) mapWantsFocus.current = screen === "map";
  const wasWide = useRef(isWide);
  useLayoutEffect(() => {
    const hasGrown = isWide && !wasWide.current;
    // What had the focus outside of it, such as the message, is out of sight now.
    const isAway = control.wantsFocus.current && !pane.current!.contains(document.activeElement);
    control.wantsFocus.current = false;
    wasWide.current = isWide;
    if (isAway || (hasGrown && document.activeElement === document.body)) pane.current!.querySelector<HTMLElement>(":scope > header .talk-button, .map-root:not([hidden]) .talk-button")?.focus();
  }, [isWide]);
  const notices = (
    <>
      {!!invalid?.length && <p className="studio-notice" role="alert">Couldn’t load {invalid.join(", ")}. Check {invalid.some((path) => path !== "map.json") && "design.json, its parent and the referenced files"}{invalid.length > 1 && invalid.includes("map.json") && ", and "}{invalid.includes("map.json") && "the planned screens in map.json"}.</p>}
      {view.notice && (
        <p className="studio-notice" role={view.notice.isProblem ? "alert" : "status"}>
          {view.notice.text}
        </p>
      )}
    </>
  );

  return (
    <RightPane ref={pane} className="studio" data-wide={view.isWide || undefined} label="Design Studio" resizeLabel="Resize Design Studio" initialWidth={control.paneWidth ?? workspace.designs.paneWidth} limits={studioWidths} onWidth={control.savePaneWidth} onClose={() => control.close(id)} onKeyDownCapture={event => {
      if (event.key !== "Escape" || event.defaultPrevented || control.comments.isOn(id) || pane.current?.querySelector(":popover-open")) return;
      const button = pane.current?.querySelector<HTMLButtonElement>(".questions[aria-expanded=true]:not([hidden] *)");
      if (!button) return;
      event.stopPropagation();
      event.preventDefault();
      button.click();
    }} onKeyDown={ignoreHeldEnter}>
      {(screen === "map" || (hadMap.current && base)) && <MapView {...shared} comments={workspace.designComments} isHidden={screen !== "map"} wantsFocus={mapWantsFocus} onSend={sendDraft}>{screen === "map" && notices}</MapView>}
      {screen === "paste" ? <Paste {...shared} pasted={view.pasted ?? ""} /> : screen === "map" ? null : !base ? <Start {...shared} /> : <Revision {...shared} revision={base} comments={workspace.designComments} onMap={hadMap.current || !isAlone ? backToMap : undefined} onSend={sendDraft} />}
      {screen !== "map" && notices}
    </RightPane>
  );
}

/** A held Enter clicks again and again. The focus moves on with the map, so the next click would land on something else. */
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat && event.target instanceof HTMLButtonElement) event.preventDefault();
}

function Start(props: ScreenProps) {
  const { discussionId, control, disabled } = props;
  const questions = useQuestions(discussionId, control, disabled);
  return (
    <>
      <header>
        <ConversationButton discussionId={discussionId} control={control} />
        <h2>Design Studio</h2>
        {!questions.open && <SendWaiting {...props} />}
        {questions.trigger()}
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <div className="question-area">
      <div className="studio-start">
        <p>Ask the agent of this discussion for a mockup, or paste HTML that you have. No repository is needed.</p>
        <Button type="button" className="primary" disabled={disabled} onClick={() => control.ask(discussionId, { type: "mockup" })}>
          Ask for a mockup
        </Button>
        <Button type="button" className="outline" disabled={disabled} onClick={() => control.ask(discussionId, { type: "directions" })}>
          Ask for three directions
        </Button>
        <button type="button" className="outline" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
          Paste HTML
        </button>
        <small>A request goes into your message, and you send it. Workspace designs appear here automatically.</small>
      </div>
      {questions.panel()}
      </div>
    </>
  );
}

function Revision({ discussionId, designs, revision, control, waiting, disabled, comments, onMap, onSend }: ScreenProps & { revision: DesignRevision; comments: DesignComment[]; onMap: (() => void) | undefined; onSend: () => void }) {
  const isCommenting = control.comments.isOn(discussionId) && !disabled;
  const commentTip = useId();
  const approvalState = useId();
  const label = designs.label(revision);
  const direction = designs.directionOf(revision);
  const newest = direction.revisions.at(-1)!;
  const parent = designs.find(revision.parentId ?? undefined);
  const isApproved = designs.approvedIds.has(revision.id);
  const isContext = designs.isContext(revision);
  const group = designs.screens.find(s => s.options.includes(revision))!;
  const replaces = group.approved;
  const questions = useQuestions(discussionId, control, disabled);
  const view = control.view(discussionId);
  const items = reviewItems(mapOf(designs, view), designs, view);
  const item = items.find(each => each.screenId === group.id);
  const onAside = (isSetAside: boolean) => isSetAside && onMap && control.showAside(revision, group.id);
  // The number before it is what everyone expects, so only another parent is worth a word.
  const isUnusual = parent && (parent.directionId !== revision.directionId || parent.number !== revision.number - 1);

  return (
    <>
      <header>
        {onMap && <button type="button" className="outline map-back" aria-keyshortcuts="V" title="Back to the same place on the map (V)" onClick={onMap}>← Map</button>}
        <ConversationButton discussionId={discussionId} control={control} />
        <h2 title={revision.title}>{revision.title}</h2>
        {revision.isSetAside && <small className="aside-state">· Set aside</small>}
        <WidthControl control={control} />
        {control.viewport === "phone" && <DeviceControl discussionId={discussionId} control={control} disabled={disabled} />}
        <button type="button" className="outline comment-toggle" aria-label="Comment" aria-pressed={isCommenting} aria-keyshortcuts="C" aria-describedby={commentTip} disabled={disabled} onClick={() => control.comments.setOn(discussionId, !isCommenting)}>
          <Icon name="comment" /> <span>Comment</span>
        </button>
        <div className="comment-tip" role="tooltip" id={commentTip}>Click an element. Click again to deselect. Drag to draw freehand. <kbd>↑</kbd> <kbd>↓</kbd> Select parent or child. <kbd>Esc</kbd> Cancel or exit.</div>
        {!questions.open && <SendWaiting discussionId={discussionId} control={control} waiting={waiting} disabled={disabled} />}
        <ExpandButton discussionId={discussionId} control={control} />
        <Menu label="More actions" className="quiet" icon={<Icon name="more" />}>
          <Button type="button" disabled={disabled} onClick={({ detail }) => detail < 2 && control.branch(revision)}>Branch {label}</Button>
          {isApproved && <Button type="button" disabled={disabled} onClick={() => control.organize(revision, "remove")}>Remove {label} from selection</Button>}
          {!revision.isSetAside && !isContext && <AsideButton className="menu-aside" onDone={onAside} revision={revision} designs={designs} control={control} disabled={disabled} />}
          {group.current !== revision && <Button type="button" disabled={disabled} onClick={() => control.organize(revision, "try")}>Try {label} in flow</Button>}
          {group.id !== revision.directionId && <Button type="button" disabled={disabled} onClick={() => control.organize(revision, "group", revision.directionId)}>Make {label} a separate screen</Button>}
          {designs.flows.flatMap(({ name, steps }) => {
            const at = steps.findIndex(({ id }) => id === group.id);
            if (at < 0 || steps.length < 2) return [];
            const where = designs.flows.length > 1 ? ` in “${name}”` : "";
            return ([[-1, "earlier"], [1, "later"]] as const).filter(([by]) => steps[at + by]).map(([, word]) => (
              <Button key={`${name} ${word}`} type="button" disabled={disabled} onClick={() => control.organize(group.current, word, name)}>Move {word}{where}</Button>
            ));
          })}
          {designs.screens.filter(s => s !== group).map(s => <Button key={s.id} type="button" disabled={disabled} onClick={() => control.organize(revision, "group", s.id)}>Group with {designs.label(s.root)} · {s.root.title}</Button>)}
          <Button type="button" title={`Save ${label} as one HTML file`} disabled={disabled} onClick={() => control.exportHtml(revision, label)}>
            Export
          </Button>
          {/* The map has these, and there is none for a single mockup. */}
          {!onMap && <Button type="button" disabled={disabled} onClick={() => control.ask(discussionId, { type: "directions" })}>Ask for three directions</Button>}
          {!onMap && <button type="button" disabled={disabled} onClick={() => control.startPaste(discussionId)}>Paste HTML…</button>}
        </Menu>
        <div className="approval-state" data-aside={revision.isSetAside}>
          {isContext && <ContextTag />}
          {(!isContext || revision.isSetAside) && <AsideButton onDone={onAside} revision={revision} designs={designs} control={control} disabled={disabled} />}
          {!isContext && (isApproved || !revision.isSetAside) && (
            <Button
              type="button"
              className={isApproved ? "approve approved" : "primary approve"}
              aria-label={isApproved ? `Remove approval for ${label}` : `Approve ${label}`}
              aria-describedby={approvalState}
              title={isApproved ? undefined : `Approve ${label}`}
              disabled={disabled}
              // The second click of a double click would take the first one back.
              onClick={({ detail }) => detail < 2 && (isApproved ? control.organize(revision, "remove") : control.approve(revision))}
            >
              {isApproved ? <><span><Icon name="check" small />Approved</span><span>Remove approval</span></> : replaces ? `Replace ${designs.label(replaces)}` : "Approve"}
            </Button>
          )}
          {/* The button names what it does, so this says what is. Always there, so that screen readers notice a change. */}
          <span role="status" id={approvalState}>{label} {isContext ? "shows the flow and needs no approval" : isApproved ? "is approved" : "is not approved"}</span>
        </div>
        {questions.trigger(changeCount(items), item ? () => control.reviewScreen(discussionId, group.id) : undefined)}
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <div className="question-area">
      <div className="question-preview">
      <Preview studio={revision.studio} revisionId={revision.id} title={`Preview of ${label}`} viewport={control.viewport} phone={control.phone} isReadable={isCommenting} layer={(view) => (
        <>
          <CommentLayer key={`comments ${revision.id}`} {...view} revision={revision} comments={comments} control={control.comments} disabled={disabled} onSend={onSend} />
          {view.hasScripts && revision.tweaks && <TweakPalette key={`tweaks ${revision.id}`} revision={revision} label={label} control={control.tweaks} frame={view.frame} disabled={disabled} />}
        </>
      )}>
        {(design) => {
          const facts = [
            isUnusual && (revision.source.kind === "branch" ? `Starts as a copy of ${designs.label(parent)}.` : `Made from ${designs.label(parent)}.`),
            design && missingText(design),
          ].filter(Boolean);
          if (facts.length === 0 && newest === revision) return null;
          return (
            <div className="studio-facts">
              <span>{facts.join(" ")}</span>
              {newest !== revision && (
                <button type="button" className="quiet" onClick={() => control.showRevision(newest)}>
                  Go to {designs.label(newest)}, the newest
                </button>
              )}
            </div>
          );
        }}
      </Preview>
      <VersionTabs designs={designs} revision={revision} control={control} />
      </div>
      {questions.panel({ discussionId, screenId: group.id, revision })}
      </div>
    </>
  );
}

function missingText({ scripts, files }: { scripts: number; files: number }) {
  const parts = [scripts > 0 && (scripts === 1 ? "1 script" : `${scripts} scripts`), files > 0 && (files === 1 ? "1 outside file" : `${files} outside files`)].filter(Boolean);
  return parts.length === 0 ? "" : `Left out ${parts.join(" and ")}.`;
}

function Paste({ pasted, ...props }: ScreenProps & { pasted: string }) {
  const { discussionId, designs, base, control, disabled } = props;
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
    <Form
      className="paste"
      onSubmit={() => {
        if (html === undefined || isTooLong) return;
        return control.paste(discussionId, html, type === "separate" || !base ? { type: "separate" } : { type, baseId: base.id });
      }}
    >
      <header>
        <ConversationButton discussionId={discussionId} control={control} />
        <h2>Paste HTML</h2>
        {/* The page that is pasted here has the shortcut. */}
        <SendWaiting {...props} shortcut={false} />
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
        <SubmitButton disabled={disabled || html === undefined || isTooLong}>Open preview</SubmitButton>
      </footer>
    </Form>
  );
}
