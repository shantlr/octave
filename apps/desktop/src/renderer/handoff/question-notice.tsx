interface Props {
  id: string;
  count: number;
  onReview: () => void;
}

/** Why the brief cannot be approved yet, and the two ways on. It stays in view while the brief scrolls. */
export function QuestionNotice({ id, count, onReview }: Props) {
  const isOne = count === 1;
  return (
    <section className="question-notice" aria-label="Question notice">
      <div id={id} role="status">
        <b>{isOne ? "1 open question blocks approval." : `${count} open questions block approval.`}</b>
        <br />
        {isOne ? "Answer it in Brainstorm or park it here." : "Answer them in Brainstorm or park them here."}
      </div>
      <button type="button" onClick={onReview}>Review questions <span aria-hidden>↑</span></button>
    </section>
  );
}
