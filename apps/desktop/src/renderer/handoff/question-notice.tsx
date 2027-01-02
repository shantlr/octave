import "./question-notice.css";

interface Props {
  id: string;
  count: number;
  /** There, the list below the briefs is where questions are parked. */
  isInPane?: boolean;
  onReview: () => void;
}

/** Why the brief cannot be approved yet, and the two ways on. It stays in view while the brief scrolls. */
export function QuestionNotice({ id, count, isInPane = false, onReview }: Props) {
  const isOne = count === 1;
  const place = isInPane ? "in the list of open questions" : "here";
  return (
    <section className="question-notice" aria-label="Question notice">
      <div id={id} role="status">
        <b>{isOne ? "1 open question blocks approval." : `${count} open questions block approval.`}</b>
        <br />
        {isOne ? `Answer it in Brainstorm or park it ${place}.` : `Answer them in Brainstorm or park them ${place}.`}
      </div>
      <button type="button" onClick={onReview}>Review questions <span aria-hidden>↑</span></button>
    </section>
  );
}
