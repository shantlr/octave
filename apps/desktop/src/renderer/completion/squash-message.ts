import type { CompletionResults, MessageProblem } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";

type Answer = Extract<CompletionResults["completion.message"], { changes: string }>;

/**
 * What a person wrote over a draft, by discussion. It outlives the dialog, so a cancel or a failed merge loses nothing, and it
 * only comes back for the changes that it was written for.
 */
const edits = new Map<string, { changes: string; text: string }>();

export const forgetEdit = (discussionId: string) => void edits.delete(discussionId);

const problems: Record<MessageProblem, string> = {
  "no-agent": "Choose an agent in the discussion to draft a message, or write it yourself.",
  "backend-unavailable": "The agent of this discussion is not available. Write the message yourself, or try again.",
  "drafting-unsupported": "The agent of this discussion cannot draft a message here. Write it yourself.",
  failed: "The message was not drafted. Write it yourself, or try again.",
};
const changed = "The review changed. Cancel and check it again.";

/** The message for what the preview with this token shows. The core has it ready, or lets an agent write it now. */
export function useSquashMessage(discussionId: string, token: string) {
  const [answer, setAnswer] = useState<Answer>();
  const [text, setText] = useState("");
  const [isDrafting, setIsDrafting] = useState(true);
  const [problem, setProblem] = useState("");
  /** Only the latest request may change what is on screen. */
  const latest = useRef(0);

  const ask = async (isRefresh: boolean) => {
    const request = ++latest.current;
    setIsDrafting(true);
    setProblem("");
    const result = await window.octave.completion.getMessage(discussionId, token, isRefresh).catch(() => undefined);
    if (request !== latest.current) return;
    setIsDrafting(false);
    if (!result) return setProblem("That did not reach Octave. Write the message yourself, or try again.");
    if (result.status === "rejected") return setProblem(changed);
    setAnswer(result);
    // A new draft that did not come leaves the words as they were.
    if (result.status === "failed") setProblem(problems[result.problem]);
    if (isRefresh) {
      if (result.status === "failed") return;
      edits.delete(discussionId);
      return setText(result.message);
    }
    const edit = edits.get(discussionId);
    if (edit?.changes === result.changes) setText(edit.text);
    else if (result.status === "ready") setText(result.message);
  };
  const askFirst = useRef(ask);
  useEffect(() => {
    void askFirst.current(false);
    return () => void latest.current++;
  }, []);

  return {
    text,
    amount: answer && { commits: answer.commits, files: answer.files },
    isDrafting,
    problem,
    edit: (next: string) => {
      setText(next);
      if (answer) edits.set(discussionId, { changes: answer.changes, text: next });
    },
    redraft: () => void ask(true),
  };
}
