import type { MergePreview } from "@octave/contracts";
import { useEffect, useId, useState } from "react";
import { Dialog, focusFirst, Icon } from "../controls.tsx";
import { GenerationField } from "../ui/generation-field.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { Confirmation } from "./completion-rules.ts";
import { useSquashMessage } from "./squash-message.ts";
import { UncommittedEdits, WorktreeNote } from "./uncommitted-edits.tsx";

interface SquashConfirmationProps {
  discussionId: string;
  /** Of the destination. */
  name: string;
  preview: MergePreview;
  confirmation: Confirmation;
  /** The review still shows what this was opened for. */
  isCurrent: boolean;
  disabled: boolean;
  onClose: () => void;
  onConfirm: (message: string) => void;
}

const count = (amount: number, one: string) => `${amount} ${amount === 1 ? one : `${one}s`}`;
/** A draft that is ready comes faster than this, and needs no word about it. */
const noticeDelay = 250;

/** The last look before a squash. What stands in the field is what the commit says. */
export function SquashConfirmation({ discussionId, name, preview, confirmation, isCurrent, disabled, onClose, onConfirm }: SquashConfirmationProps) {
  const { text, amount = preview.result, isDrafting, problem, edit, redraft } = useSquashMessage(discussionId, confirmation.token);
  const [isSlow, setIsSlow] = useState(false);
  const field = useId();
  useEffect(() => {
    if (!isDrafting) return setIsSlow(false);
    const timer = setTimeout(() => setIsSlow(true), noticeDelay);
    return () => clearTimeout(timer);
  }, [isDrafting]);
  const isShownDrafting = isDrafting && isSlow;
  const [isAccepted, setIsAccepted] = useState(false);
  const { uncommitted } = preview;
  const canConfirm = isCurrent && !disabled && !isDrafting && text.trim() !== "" && (!uncommitted?.hasMixedEdits || isAccepted);

  return (
    <Dialog label="Squash and merge" className="commit-merge" onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (canConfirm) onConfirm(text);
      }}>
        <h2>Squash and merge</h2>
        <p className="summary">{amount ? `${count(amount.commits, "commit")} across ${count(amount.files, "file")}` : "This work"} will become one commit on {name}.</p>
        <div className="message-head">
          <label htmlFor={field}>Commit message</label>
          <Button type="button" isWorking={isDrafting} workingText="Drafting" disabled={disabled || !isCurrent} onClick={redraft}><Icon name="restart" small /> Regenerate</Button>
        </div>
        <div className="message-draft">
          <GenerationField isGenerating={isShownDrafting} label="Drafting message…" hasBorderLight>
            <textarea id={field} value={text} disabled={isDrafting} aria-busy={isDrafting} onChange={({ target }) => edit(target.value)} />
          </GenerationField>
          {(problem || !isCurrent) && <p role="alert">{isCurrent ? problem : "The review changed. Cancel and check it again."}</p>}
        </div>
        {isCurrent && uncommitted && <UncommittedEdits branch={preview.branch} uncommitted={uncommitted} isAccepted={isAccepted} onAccept={setIsAccepted} />}
        {confirmation.removesCheckout && <WorktreeNote />}
        <footer>
          <button type="button" className="outline" ref={focusFirst} onClick={onClose}>Cancel</button>
          <SubmitButton disabled={!canConfirm}><span>Squash into {name}</span></SubmitButton>
        </footer>
      </form>
    </Dialog>
  );
}
