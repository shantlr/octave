import { maxAttachmentBytes, splitAttachments, withAttachments } from "@octave/contracts";
import { useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { Icon } from "./controls.tsx";

/** Local agents can open these paths again on later turns, even after the original moves. */
export function useAttachments(field: RefObject<HTMLTextAreaElement | null>, draft: string, limit: number, change: (text: string) => void, disabled: boolean) {
  const { body, files: attached } = splitAttachments(draft);
  const picker = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function attach(files: File[]) {
    const target = field.current;
    if (!target || disabled || saving || !files.length) return;
    if (files.some((file) => file.size > maxAttachmentBytes)) return setError("Choose files up to 25 MB each.");
    setSaving(true);
    setError("");
    try {
      const added = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        added.push(await window.octave.saveAttachment(file.name, bytes));
      }
      if (!target.isConnected) return;
      const text = withAttachments(target.value, [...attached, ...added]);
      if (text.length > limit) return setError("Shorten the text before attaching files.");
      change(text);
      target.focus();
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
    chips: attached.length > 0 && (
      <div className="attachment-list">
        {attached.map(({ name, id }, index) => (
          <button type="button" className="outline" key={id + index} aria-label={`Remove ${name}`} title={`Remove ${name}`}
            disabled={disabled || saving} onClick={() => {
              setError("");
              change(withAttachments(body, attached.filter((_, i) => i !== index)));
              field.current?.focus();
            }}>
            <span>{name}</span><Icon name="close" />
          </button>
        ))}
      </div>
    ),
    controls: (
      <>
        <input hidden type="file" multiple ref={picker} onChange={({ target }) => {
          void attach(Array.from(target.files ?? []));
          target.value = "";
        }} />
        <button type="button" className="quiet" disabled={disabled || saving} onClick={() => picker.current?.click()} title="Attach files">
          <Icon name="plus" /> {saving ? "Attaching…" : "Attach"}
        </button>
        {error && <span role="alert">{error}</span>}
      </>
    ),
    events: {
      onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
        if (!event.clipboardData.files.length) return;
        event.preventDefault();
        void attach(Array.from(event.clipboardData.files));
      },
      onDragOver(event: DragEvent<HTMLTextAreaElement>) {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      },
      onDrop(event: DragEvent<HTMLTextAreaElement>) {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        void attach(Array.from(event.dataTransfer.files));
      },
    },
  };
}
