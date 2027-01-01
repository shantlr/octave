import type { Entry, PassageComment } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, type RefObject } from "react";
import { useCommenting } from "../comments.tsx";
import { ImageGroup } from "../image-group.tsx";
import { Markdown } from "../markdown.tsx";

interface FindingsProps {
  entry: Entry;
  /** All comments in the message to the agent of the experiment. */
  comments: PassageComment[];
  /** What scrolls around the findings. */
  page: RefObject<HTMLElement | null>;
  message: RefObject<HTMLTextAreaElement | null>;
  coreStopped: boolean;
  /** A comment to open at its passage. */
  wanted: PassageComment | undefined;
  onShown: () => void;
  /** Says why the message has to wait for the note, or nothing. */
  onNoteProblem: (problem: string) => void;
}

/** The latest reply of the experiment, beside its conversation. People comment on it here as they do there. */
export function Findings({ entry, comments, page, message, coreStopped, wanted, onShown, onNoteProblem }: FindingsProps) {
  const own = useMemo(() => comments.filter(({ entryId }) => entryId === entry.id), [comments, entry.id]);
  const commenting = useCommenting({
    surface: "findings", discussionId: entry.discussionId, message, coreStopped,
    // A note can still be about earlier findings, so it has to see those comments as well.
    comments,
    thread: { ref: page, older: null, loadOlder: () => Promise.resolve(false), hold: () => {}, scrollTo: (top) => page.current!.scrollTo({ top }) },
  });
  const noteProblem = commenting.submission.reason ?? "";
  useLayoutEffect(() => {
    onNoteProblem(noteProblem);
    return () => onNoteProblem("");
  }, [noteProblem, onNoteProblem]);
  useEffect(() => {
    if (!wanted) return;
    onShown();
    commenting.reveal(wanted);
  }, [wanted]);

  return (
    <div className="experiment-findings" onClick={commenting.onClick} onMouseMove={commenting.onMouseMove}>
      <small>Select text to comment</small>
      <ImageGroup><Markdown text={entry.text} entryId={entry.id} comments={own} /></ImageGroup>
      {commenting.note}
    </div>
  );
}
