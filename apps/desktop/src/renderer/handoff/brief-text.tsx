import { briefLines, type Brief, type DecisionRecord } from "@octave/contracts";
import { Fragment, useEffect, useRef, type RefObject } from "react";
import { Markdown } from "../markdown.tsx";
import { Button } from "../ui/button.tsx";
import { lists } from "./document.ts";
import { sectionNames } from "./words.ts";

interface Props {
  brief: Brief;
  decisions: DecisionRecord[];
  /** The heading of the open questions. */
  questions: RefObject<HTMLHeadingElement | null>;
  disabled: boolean;
  isParking: boolean;
  onPark: (question: string) => Promise<void>;
  /** Where the keyboard goes on after the last question. */
  after: () => HTMLButtonElement | null;
}

/** The whole brief, as an approval freezes it. Open questions can be put off right where they stand. */
export function BriefText({ brief, decisions, questions, disabled, isParking, onPark, after }: Props) {
  const list = useRef<HTMLUListElement>(null);
  /** Where the question stood that is being parked. */
  const parkedAt = useRef<number>(undefined);
  // The button of a parked question takes the focus with it. The keyboard goes on from the next question, or from the start after the last one.
  // A notice that appears in the same moment is only there after the layout.
  useEffect(() => {
    const index = parkedAt.current;
    if (isParking || index === undefined) return;
    parkedAt.current = undefined;
    if (document.activeElement !== document.body) return;
    const left = list.current?.querySelectorAll("button") ?? [];
    (left[Math.min(index, left.length - 1)] ?? after())?.focus();
  }, [isParking]);
  // An experiment brings headings of its own.
  const hasHeading = /^\s*#/.test(brief.goal);
  return (
    <>
      <div aria-label="Brief preview">
        {!hasHeading && brief.goal.trim() && <h2>{sectionNames.goal}</h2>}
        <Markdown text={brief.goal} entryId={null} comments={undefined} />
        {lists.map((key) => briefLines(brief[key]).length > 0 && <Fragment key={key}>
          {key === "openQuestions" ? <h2 ref={questions} tabIndex={-1}>{sectionNames[key]}</h2> : <h2>{sectionNames[key]}</h2>}
          <ul ref={key === "openQuestions" ? list : undefined}>{briefLines(brief[key]).map((line, index) => <li key={index}>{line}
            {key === "openQuestions" && <Button className="quiet" disabled={disabled} onClick={() => {
              parkedAt.current = index;
              return onPark(line);
            }}>Park for later</Button>}
          </li>)}</ul>
        </Fragment>)}
      </div>
      {decisions.length > 0 && <><h2>Decisions</h2><ul>{decisions.map(({ id, text, rationale }) => <li key={id}>{text}{rationale && " · " + rationale}</li>)}</ul></>}
      {brief.artifacts.filter(({ kind }) => kind === "studio-flow").map(({ id, label }) => <p className="handoff-flow" key={id}>{label}</p>)}
    </>
  );
}
