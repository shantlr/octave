import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { Icon } from "../../controls.tsx";
import { sendKey } from "../../shortcuts.ts";
import { SubmitButton } from "../../ui/submit-button.tsx";
import type { Designs } from "../studio-state.ts";
import type { Tour } from "../use-studio.ts";
import { versionsOf, type MapModel, type MapScreen } from "./map-model.ts";
import { summaryOf, wordsOf, type FreshVersion, type ReplyParts, type ReviewItem, type ReviewPoints } from "./review-items.ts";

export interface PanelActions {
  fold: (isFolded: boolean) => void;
  close: () => void;
  go: (at: number) => void;
  next: () => void;
  look: (look: Tour["look"], revisionId?: string) => void;
  mark: (key: string) => void;
  answer: (question: string, option: string) => void;
  pick: (revisionId: string) => void;
  write: (words: string) => void;
}

interface ReviewPanelProps {
  tour: Tour;
  model: MapModel;
  designs: Designs;
  screen: MapScreen;
  item: ReviewItem;
  /** The version on screen, when that is new. */
  fresh: FreshVersion | undefined;
  points: ReviewPoints | undefined;
  parts: ReplyParts;
  /** Undefined when there is no mockup that a note could belong to. */
  note: string | undefined;
  /** Stops with a note or an answer. */
  said: ReadonlySet<string>;
  disabled: boolean;
  /** Missing where the message is in sight, and while nothing waits. */
  onSend: (() => Promise<unknown>) | undefined;
  hasSendKey: boolean;
  actions: PanelActions;
}

/** Ideas become part of the note, where they can still be changed. */
const separator = "; ";
export function withIdea(note: string, idea: string) {
  const all = note.split(separator).filter((part) => part.trim() !== "");
  return (all.includes(idea) ? all.filter((part) => part !== idea) : [...all, idea]).join(separator);
}

export function ReviewPanel(props: ReviewPanelProps) {
  const { tour, designs, screen, item, points, parts, note, said, disabled, onSend, hasSendKey, actions, model, fresh } = props;
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stop = tour.stops[tour.at]!;
  // Another stop starts at its top. An answer leaves the panel where it is.
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [stop, tour.isFolded]);
  /** The button under the pointer or the focus is another one afterwards. */
  const focusAfter = (selector: string) => requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));

  const versions = versionsOf(screen).filter(({ isSetAside }) => !isSetAside);
  const isChoice = versions.length > 1 && !versions.some(({ id }) => designs.approvedIds.has(id));
  const { question } = screen;
  const isAsking = question !== undefined && !designs.answered.has(question.text);
  const viewed = versions.find(({ id }) => id === tour.revisionId) ?? screen.main;

  if (tour.isFolded) {
    const isAnswered = (question && parts.answers?.[question.text]) !== undefined || (isChoice && parts.picks?.[screen.id] !== undefined);
    const open = { ...item, isChoice: isChoice && parts.picks?.[screen.id] === undefined };
    return (
      <section ref={panel} className="review-panel" data-folded aria-label="Review">
        <button type="button" className="review-line" aria-expanded={false} title="Show what changed and what is open" onClick={() => {
          actions.fold(false);
          focusAfter('[aria-expanded="true"]');
        }}>
          <span><b>{screen.name}{versions.length > 1 && viewed && ` ${designs.label(viewed)}`}</b> · {summaryOf(open, versions.length, points, isAnswered)}</span>
          <em>Show</em>
        </button>
        <button type="button" className="quiet" aria-label="Close review" title="Close. Everything stays new." onClick={actions.close}><Icon name="close" /></button>
      </section>
    );
  }

  const [headline, sentence] = wordsOf({ ...item, isChoice }) ?? ["Reviewed", ""];
  const answer = question && parts.answers?.[question.text]?.option;
  const pick = parts.picks?.[screen.id]?.revisionId;
  const best = isChoice ? versions.find(({ about }) => about?.review?.recommended) : undefined;
  const canCompare = tour.look !== "all" && fresh?.before !== undefined;
  const isChanged = fresh !== undefined && tour.look !== "all";
  const ideas = tour.look === "all" ? [] : (viewed?.about?.review?.ideas ?? []);
  const next = model.find(tour.stops[tour.at + 1]);
  const written = (note ?? "").trim() !== "";
  const left = [isChoice && !pick && "the choice", isAsking && !answer && "the question"].filter(Boolean).join(" and ");
  const means = [(written || answer || pick) && "Kept. It goes out when you press Send.", left ? `Moving on leaves ${left} open.` : !written && !answer && !pick ? "Moving on approves nothing." : ""].filter(Boolean).join(" ");
  const looks: [string, () => void, boolean][] = [
    ...(canCompare ? [["Before", () => actions.look("before", viewed?.id), tour.look === "before"] as [string, () => void, boolean]] : []),
    ...(versions.length > 1
      ? [...versions.map((version): [string, () => void, boolean] => [designs.label(version), () => actions.look("after", version.id), tour.look === "after" && version === viewed]), [versions.length === 2 ? "Both" : "All", () => actions.look("all"), tour.look === "all"] as [string, () => void, boolean]]
      : canCompare ? [["After", () => actions.look("after"), tour.look === "after"] as [string, () => void, boolean]] : []),
    ...(canCompare ? [["Side by side", () => actions.look("both", viewed?.id), tour.look === "both"] as [string, () => void, boolean]] : []),
  ];
  const advance = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    actions.next();
  };

  return (
    <section ref={panel} className="review-panel" aria-label="Review">
      <div ref={scroll} className="review-scroll">
        <div className="review-close">
          <button type="button" className="quiet" aria-expanded aria-label="Show only one line" title="Show only one line" onClick={() => {
            actions.fold(true);
            focusAfter('[aria-expanded="false"]');
          }}><Icon name="down" /></button>
          <button type="button" className="quiet" aria-label="Close review" title="Close. What you did not pass stays new." onClick={actions.close}><Icon name="close" /></button>
        </div>
        <div className="review-top">
          <nav aria-label="Screens in this review">
            {tour.stops.map((id, at) => (
              <button key={id} type="button" aria-current={at === tour.at ? "step" : undefined} data-said={said.has(id) || undefined} aria-label={said.has(id) ? `${model.find(id)?.name}, with your words` : undefined} onClick={() => actions.go(at)}>{model.find(id)?.name}</button>
            ))}
          </nav>
          {looks.length > 1 && (
            <div className="viewports" role="group" aria-label="Version">
              {looks.map(([name, show, isShown]) => <button key={name} type="button" aria-pressed={isShown} onClick={show}>{name}</button>)}
            </div>
          )}
        </div>
        <h3>{screen.name} · {headline}</h3>
        {sentence && <p>{sentence}</p>}

        {isChoice && (
          <div className="review-part" role="group" aria-label="Choose a version">
            <h4>Which one should go on?</h4>
            {versions.map((version) => (
              <button key={version.id} type="button" className="review-version" aria-pressed={pick === version.id} disabled={disabled} onClick={() => actions.pick(version.id)}>
                <b>Go on with {designs.label(version)}</b>{version === best && <em>Octave’s pick</em>}
                <small>{version.about?.review?.tradeoff ?? version.title}</small>
              </button>
            ))}
            {best && <small>{best.about?.review?.recommended}</small>}
          </div>
        )}

        {isAsking && (
          <div className="review-part" role="group" aria-label="Question">
            <h4>Octave needs to know</h4>
            <strong>{question.text}</strong>
            <div className="review-options">
              {question.options.map((option) => (
                <button key={option} type="button" className="outline" aria-pressed={answer === option} disabled={disabled} onClick={() => actions.answer(question.text, option)}>{option}{question.preferred === option && <em>Octave’s pick</em>}</button>
              ))}
            </div>
            {question.reason && <small>{question.reason}</small>}
          </div>
        )}

        {isChanged && (points === undefined ? <div className="review-part"><h4>What changed</h4><small role="status">Comparing it with what you saw last…</small></div> : (
          <div className="review-part" role="group" aria-label="What changed">
            <h4>{fresh.before ? "What changed" : "What is new"}{versions.length > 1 && viewed && ` in ${designs.label(viewed)}`}</h4>
            {[...points.told, ...points.untold].map((point) => (
              <button key={point.key} type="button" className="review-point" data-untold={point.number === undefined || undefined} aria-pressed={tour.mark === point.key} disabled={!point.place} title={!point.place ? undefined : point.on === "before" ? "Show where it was" : "Show it on the screen"} onClick={() => actions.mark(point.key)}>
                {point.number !== undefined && <b>{point.number}</b>}
                <span>{point.text}{point.number === undefined && <small>Not mentioned by the agent</small>}</span>
              </button>
            ))}
            {points.more > 0 && <small>And {points.more} smaller {points.more === 1 ? "difference" : "differences"} nobody mentioned.</small>}
            {points.told.length + points.untold.length === 0 && <small>{fresh.before ? "The page is another one, and nothing you can see or use differs." : "This screen has no earlier version."}</small>}
          </div>
        ))}

        {ideas.length > 0 && note !== undefined && (
          <div className="review-part" role="group" aria-label="Ideas">
            <h4>Ideas from Octave</h4>
            {ideas.map((idea) => {
              const isIn = note.split(separator).includes(idea);
              return <button key={idea} type="button" className="review-idea" aria-pressed={isIn} disabled={disabled} onClick={() => actions.write(withIdea(note, idea))}><Icon name={isIn ? "check" : "plus"} small />{idea}</button>;
            })}
          </div>
        )}

        {note !== undefined && <input aria-label="Note" placeholder={`Anything to change on ${screen.name}?`} value={note} readOnly={disabled} onChange={({ target }) => actions.write(target.value)} onKeyDown={advance} />}
      </div>
      <footer>
        <small role="status">{means}</small>
        <button type="button" className="outline" disabled={tour.at === 0} onClick={() => actions.go(tour.at - 1)}>Back</button>
        <button type="button" className="outline review-next" onClick={actions.next}>{next ? `Next: ${next.name} →` : "Finish review"}</button>
        {onSend && <SubmitButton type="button" shortcut={hasSendKey} disabled={disabled} title={`Send your answers, notes and comments (${sendKey})`} onClick={onSend}>Send</SubmitButton>}
      </footer>
    </section>
  );
}
