import { addAttachments, maxMessageLength, splitAttachments, withAttachments, type Attachment } from "@octave/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { fileEvents } from "../attachments.tsx";
import { forgetThumbnail, useThumbnail } from "../attachment-list.tsx";
import { Icon } from "../controls.tsx";
import { ariaKeys, attachKey, label } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import { AttachmentPreview } from "./attachment-preview.tsx";
import { clearImportProblem, importFiles, useImports } from "./idea-files.ts";
import "./attachments.css";

interface IdeaAttachmentsOptions {
  /** The idea, or the draft of a project. Files go there, whatever is on screen by the time they are stored. */
  place: string;
  text: string;
  disabled: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  onEdit: (text: string) => void;
  /** Changes the text as it is by then. `change` returns nothing when the files do not fit. Returns false when nobody can have them any more. */
  onAdd: (change: (text: string) => string | undefined) => Promise<boolean>;
}

/** The files of an idea, which are lines in its text. The field shows the rest. */
export function useIdeaAttachments({ place, text, disabled, field, onEdit, onAdd }: IdeaAttachmentsOptions) {
  const { body, files } = splitAttachments(text);
  const { isImporting, problem } = useImports(place);
  const picker = useRef<HTMLInputElement>(null);
  const [shownId, setShownId] = useState<string>();
  const shown = files.find(({ id }) => id === shownId);

  // Seen by now. One that comes after this screen has closed waits for the next visit.
  useEffect(() => () => clearImportProblem(place), [place]);

  const attach = (given: File[]) => {
    if (disabled || given.length === 0) return;
    void importFiles(place, given, async (added) => {
      let isTooLong = false;
      const isThere = await onAdd((current) => {
        const next = addAttachments(current, added);
        isTooLong = next.length > maxMessageLength;
        return isTooLong ? undefined : next;
      });
      if (isTooLong) return "Shorten the text before attaching files.";
      return isThere ? undefined : "This idea was deleted, so nothing was attached.";
    });
    field.current?.focus();
  };
  const remove = (file: Attachment) => {
    clearImportProblem(place);
    onEdit(withAttachments(body, files.filter((other) => other !== file)));
    forgetThumbnail(file.id);
    field.current?.focus();
  };

  return {
    body,
    isImporting,
    edit: (value: string) => onEdit(withAttachments(value, files)),
    maxLength: Math.max(0, maxMessageLength - withAttachments("x", files).length + 1),
    events: fileEvents(attach),
    shortcut: { ...attachKey, editing: true, disabled, run: () => picker.current?.click() },
    list: (
      <>
        {files.length > 0 && (
          <div className="idea-files" role="group" aria-label="Attachments">
            {files.map((file, index) => (
              // Pasted lines can name a file twice.
              <AttachmentChip key={`${file.id}-${files.slice(0, index).filter(({ id }) => id === file.id).length}`} file={file} disabled={disabled} onOpen={() => setShownId(file.id)} onRemove={() => remove(file)} />
            ))}
          </div>
        )}
        {problem && <p className="idea-files-problem" role="alert">{problem}</p>}
        {shown && <AttachmentPreview key={shown.id} file={shown} onClose={() => setShownId(undefined)} />}
      </>
    ),
    button: (
      <>
        <input hidden type="file" multiple ref={picker} onChange={({ target }) => {
          attach(Array.from(target.files ?? []));
          target.value = "";
        }} />
        <Button type="button" className="quiet idea-attach" isWorking={isImporting} disabled={disabled} aria-keyshortcuts={ariaKeys(attachKey)} title={`Attach files (${label(attachKey)})`} onClick={() => picker.current?.click()}>
          <Icon name="paperclip" /> Attach
        </Button>
      </>
    ),
  };
}

interface ChipProps {
  file: Attachment;
  disabled: boolean;
  onOpen: () => void;
  onRemove: () => void;
}

/** The sign of a file without a picture: how its name ends. */
function kindOf(name: string) {
  const end = /[^.]\.([^.]+)$/.exec(name)?.[1];
  return end === undefined ? undefined : end.slice(0, 4).toUpperCase();
}

function AttachmentChip({ file, disabled, onOpen, onRemove }: ChipProps) {
  const thumbnail = useThumbnail(file);
  const { name } = file;
  return (
    <div className="idea-file">
      <button type="button" aria-label={`Preview ${name}`} title={`Preview ${name}`} aria-haspopup="dialog" onClick={onOpen}>
        {typeof thumbnail === "string" ? <img src={thumbnail} alt="" draggable={false} /> : <i aria-hidden>{thumbnail === null && (kindOf(name) ?? <Icon name="file" small />)}</i>}
        <span>{name}</span>
      </button>
      <button type="button" aria-label={`Remove ${name}`} title={`Remove ${name}`} disabled={disabled} onClick={onRemove}>
        <Icon name="close" small />
      </button>
    </div>
  );
}
