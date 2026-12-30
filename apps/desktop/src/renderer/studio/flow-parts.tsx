import type { DesignRevision } from "@octave/contracts";
import { Icon, Menu } from "../controls.tsx";
import type { Rect } from "./canvas-layout.ts";
import { AsideButton } from "./aside-button.tsx";
import { hasOwnRow } from "./flow-layout.ts";
import type { PlacedDesign, PlacedFlow, PlacedStep } from "./flow-layout.ts";
import { relationOf, sharedText } from "./flow-words.ts";
import { Preview } from "./preview.tsx";
import type { Designs } from "./studio-state.ts";
import type { StudioControl } from "./use-studio.ts";

type Screen = Designs["screens"][number];

/** What a part of the canvas can do. None of it depends on the camera. */
export interface FlowActions {
  preview: (flow: string, screenId: string, revision: DesignRevision) => void;
  focus: (flow: string | undefined) => void;
  toggleHistory: (key: string) => void;
  branch: (flow: string, step: PlacedStep) => void;
  /** Someone got there with the keyboard. */
  reveal: (target: Element, card: Rect) => void;
}

interface PartProps {
  designs: Designs;
  control: StudioControl;
  disabled: boolean;
  actions: FlowActions;
}

interface FlowProps extends PartProps {
  flow: PlacedFlow;
  isFocused: boolean;
  /** What the next message is about. */
  selected: DesignRevision | undefined;
  /** The places that have a picture now. */
  pictures: ReadonlySet<string>;
}

const at = ({ x, y, width, height }: Rect) => ({ left: x, top: y, width, height });

/** One flow with everything that belongs to it. All of it has its place from the layout, so it moves as one. */
export function FlowLane({ flow, isFocused, selected, pictures, ...shared }: FlowProps) {
  const { designs, control, disabled, actions } = shared;
  const { name, steps, head, divider } = flow;
  const approved = steps.filter(({ step }) => step.approved).length;
  const isOne = designs.flows.length === 1;
  return (
    <section aria-label={name}>
      {divider && <div className="flow-divider" style={at(divider)} />}
      <div className="flow-head" style={at(head)}>
        {isOne ? <h3 title={name}>{name}</h3> : (
          <button type="button" className="outline" title={isFocused ? "Show all flows" : `Show only ${name}`} aria-label={isFocused ? `Leave ${name}` : `Focus ${name}`} onClick={() => actions.focus(isFocused ? undefined : name)}>
            <span>{name}</span> {isFocused ? "↙" : "↗"}
          </button>
        )}
        <small>{approved} of {steps.length} approved</small>
      </div>
      <ol aria-label={`Screens of ${name}`}>
        {steps.map((placed, index) => {
          const { key, step, number, heading, card, link, history } = placed;
          const { root, current, options } = step;
          const label = designs.label(current);
          const shares = sharedText(designs.flows.filter(({ steps }) => steps.some(({ id }) => id === step.id)).length);
          const { isSetAside } = current;
          const designsButton = options.length > 1 && (
            <button type="button" className="outline" aria-label={`${history ? "Hide" : "Show"} designs of ${label}`} aria-expanded={history !== undefined} onClick={() => actions.toggleHistory(key)}>
              {history ? "Hide" : "Show"} designs
            </button>
          );
          const isApproved = step.approved === current;
          const isLast = index === steps.length - 1;
          return (
            <li key={key} aria-label={`${number}. ${root.title}`} data-screen={step.id}>
              <div className="step-heading" style={at(heading)}>
                <i>{number}</i>
                <h4 title={root.title}>{root.title}</h4>
                <Menu label={`Arrange ${label}`} className="quiet" icon={<Icon name="more" />}>
                  <button type="button" disabled={disabled || index === 0} onClick={() => void control.organize(current, "earlier", name)}>Move {label} earlier</button>
                  <button type="button" disabled={disabled || isLast} onClick={() => void control.organize(current, "later", name)}>Move {label} later</button>
                  <button type="button" disabled={disabled} onClick={() => actions.branch(name, placed)}>Branch {label}</button>
                </Menu>
              </div>
              <article className="canvas-card" aria-label={label} data-place={key} data-current={selected === current || undefined} data-pending={(!isApproved && !isSetAside) || undefined} data-aside={isSetAside} style={at(card)} onFocus={({ target }) => actions.reveal(target, card)}>
                <Picture {...placed} designs={designs} hasPicture={pictures.has(key)} isCurrent={selected === current} onOpen={() => actions.preview(name, step.id, current)}>
                  {shares && (options.length > 1 || !isApproved) && <span className="shared">{shares}</span>}
                </Picture>
                <div className="card-actions">
                  {isSetAside ? <small>Set aside</small> : <ApprovalButton screen={step} revision={current} designs={designs} control={control} disabled={disabled} />}
                  {shares && options.length < 2 && isApproved && <span className="shared">{shares}</span>}
                  <AsideButton revision={current} designs={designs} control={control} disabled={disabled} />
                  {!hasOwnRow(step) && designsButton}
                </div>
                {hasOwnRow(step) && <div className="card-actions">{designsButton}</div>}
              </article>
              {history && <div className="history-line" style={at(history.line)} />}
              {history && (
                <ul aria-label={`Designs of ${root.title}`}>
                  {history.entries.map((entry) => <HistoryCard key={entry.key} {...shared} entry={entry} screen={step} flow={name} hasPicture={pictures.has(entry.key)} isCurrent={selected === entry.revision && selected !== current} />)}
                </ul>
              )}
              {link && <Transition {...link} action={step.action} change={step.change} isPlain={!steps.some(({ step }) => step.action || step.change)} />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The arrow runs from one card to the next. Screens that nobody put in a sequence have none. */
function Transition({ action, change, isPlain, ...place }: Rect & { action: string; change: string; isPlain: boolean }) {
  if (isPlain) return null;
  return (
    <div className="flow-link" role="group" aria-label={`${action || "Next"} transition`} style={at(place)}>
      {action && <strong title={action}>{action}</strong>}
      {change && <small title={change}>{change}</small>}
    </div>
  );
}

function Picture({ revision, designs, hasPicture, isCurrent, onOpen, children }: PlacedDesign & { designs: Designs; hasPicture: boolean; isCurrent: boolean; onOpen: () => void; children?: React.ReactNode }) {
  const label = designs.label(revision);
  return (
    <button type="button" className="card-open" aria-label={`Open ${label}, ${revision.title}${designs.approvedIds.has(revision.id) ? ", approved" : revision.isSetAside ? ", set aside" : ""}`} title={revision.title} aria-current={isCurrent} onClick={onOpen}>
      <span className="thumbnail" inert>
        {hasPicture ? <Preview studio={revision.studio} revisionId={revision.id} title="" viewport="desktop" isThumbnail /> : <span className="no-thumbnail">{label}</span>}
      </span>
      <span className="card-caption">
        <span className="card-title"><strong>{label}</strong> <span>{revision.title}</span></span>
        {children}
      </span>
    </button>
  );
}

/** Looking at it changes nothing. Only its button puts it into the flow. */
function HistoryCard({ entry, screen, flow, hasPicture, isCurrent, designs, control, disabled, actions }: PartProps & { entry: PlacedDesign; screen: Screen; flow: string; hasPicture: boolean; isCurrent: boolean }) {
  const { revision, card, key } = entry;
  const label = designs.label(revision);
  const isInFlow = revision === screen.current;
  return (
    <li aria-label={label}>
      <small className="history-relation" style={{ left: card.x, top: card.y - 24, width: card.width }}>
        {relationOf(designs, revision)}{designs.approvedIds.has(revision.id) && <> · <Icon name="check" small /> Approved</>}
      </small>
      <article className="canvas-card history-card" aria-label={`${label} in the history`} data-place={key} data-current={isCurrent || undefined} data-aside={revision.isSetAside} style={at(card)} onFocus={({ target }) => actions.reveal(target, card)}>
        <Picture {...entry} designs={designs} hasPicture={hasPicture} isCurrent={isCurrent} onOpen={() => actions.preview(flow, screen.id, revision)} />
        <div className="card-actions">
          {revision.isSetAside ? <small>Set aside</small> : (
            <button type="button" className="outline pick" disabled={disabled || isInFlow} onClick={() => void control.organize(revision, "try")}>
              {isInFlow ? <><Icon name="check" small /> In flow</> : `Try ${label} in flow`}
            </button>
          )}
          <AsideButton revision={revision} designs={designs} control={control} disabled={disabled} />
        </div>
      </article>
    </li>
  );
}

/** One approval for each screen, wherever the screen stands. */
export function ApprovalButton({ screen, revision, designs, control, disabled }: { screen: Screen; revision: DesignRevision } & Omit<PartProps, "actions">) {
  const label = designs.label(revision);
  const { approved } = screen;
  const isApproved = approved === revision;
  const words = isApproved ? "Approved" : approved ? `Replace ${designs.label(approved)} with ${label}` : `Approve ${label}`;
  return (
    <button
      type="button"
      className={isApproved ? "approval approved" : "approval"}
      aria-label={isApproved ? `${label} approved, remove from Handoff` : words}
      title={isApproved ? `Remove ${label} from Handoff` : words}
      disabled={disabled}
      // The second click of a double click would take the first one back.
      onClick={({ detail }) => detail < 2 && void (isApproved ? control.organize(revision, "remove") : control.approve(revision))}
    >
      {isApproved ? <><Icon name="check" small /> Approved</> : words}
    </button>
  );
}
