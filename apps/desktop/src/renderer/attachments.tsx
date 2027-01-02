import { maxAttachmentBytes, splitAttachments, withAttachments, type Attachment } from "@octave/contracts";
import { useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { AttachmentList } from "./attachment-list.tsx";
import { Icon } from "./controls.tsx";
import type { DraftPlace } from "./drafts.ts";
import { useWorkspaceStore } from "./workspace.ts";
import { Button } from "./ui/button.tsx";

/** React also passes on what happens in an open preview, which is a dialog of its own. */
const isInside = ({ currentTarget, target }: ClipboardEvent | DragEvent) => currentTarget.contains(target as Node);

/** Files that are pasted or dropped anywhere in an element. Text goes where it always goes. */
export const fileEvents = (attach: (files: File[]) => void) => ({
  onPaste(event: ClipboardEvent<HTMLElement>) {
    if (!isInside(event) || !event.clipboardData.files.length) return;
    event.preventDefault();
    attach(Array.from(event.clipboardData.files));
  },
  onDragOver(event: DragEvent<HTMLElement>) {
    if (isInside(event) && event.dataTransfer.types.includes("Files")) event.preventDefault();
  },
  onDrop(event: DragEvent<HTMLElement>) {
    if (!isInside(event) || !event.dataTransfer.files.length) return;
    event.preventDefault();
    attach(Array.from(event.dataTransfer.files));
  },
});

/**
 * Local agents can open these paths again on later turns, even after the original moves. Files take a moment, so they join the
 * draft that they were given to, whatever is on screen by then.
 */
export function useAttachments(field: RefObject<HTMLTextAreaElement | null>, place: DraftPlace, draft: string, limit: number, change: (text: string) => void, disabled: boolean, isCompact = false) {
  const { body, files: attached } = splitAttachments(draft);
  const changeDraft = useWorkspaceStore((state) => state.changeDraft);
  const picker = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function attach(files: File[]) {
    const target = field.current;
    if (!target || disabled || !files.length) return;
    if (saving) return setError("Still attaching the last files. Add these again in a moment.");
    if (files.some((file) => file.size > maxAttachmentBytes)) return setError("Choose files up to 25 MB each.");
    setSaving(true);
    setError("");
    try {
      const added: Attachment[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        added.push(await window.octave.saveAttachment(file.name, bytes));
      }
      await changeDraft(place, (current) => {
        const { body, files: earlier } = splitAttachments(current);
        const text = withAttachments(body, [...earlier, ...added]);
        if (text.length <= limit) return text;
        setError("Shorten the text before attaching files.");
        return undefined;
      });
      if (target.isConnected) target.focus();
    } catch {
      setError("Could not attach the files. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return {
    saving,
    body,
    edit: (value: string) => change(withAttachments(value, attached)),
    maxLength: Math.max(0, limit - withAttachments("x", attached).length + 1),
    list: (
      <AttachmentList files={attached} disabled={disabled || saving} onRemove={(index) => {
        setError("");
        change(withAttachments(body, attached.filter((_, i) => i !== index)));
        field.current?.focus();
      }} />
    ),
    hasFiles: attached.length > 0,
    controls: (
      <>
        <input hidden type="file" multiple ref={picker} onChange={({ target }) => {
          void attach(Array.from(target.files ?? []));
          target.value = "";
        }} />
        {isCompact ? (
          <Button type="button" className="quiet attach" isWorking={saving} disabled={disabled} onClick={() => picker.current?.click()} aria-label="Attach files" title={saving ? "Attaching" : "Attach files"}>
            <Icon name="paperclip" />
          </Button>
        ) : (
          <Button type="button" className="quiet" isWorking={saving} workingText={<><Icon name="plus" /> Attaching</>} disabled={disabled} onClick={() => picker.current?.click()} title="Attach files">
            <Icon name="plus" /> Attach
          </Button>
        )}
      </>
    ),
    error: error && <span role="alert">{error}</span>,
    events: fileEvents((files) => void attach(files)),
  };
}
