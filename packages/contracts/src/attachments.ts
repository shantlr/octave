export interface Attachment {
  id: string;
  name: string;
  path: string;
}

export const attachmentId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function validAttachmentName(name: unknown): name is string {
  return typeof name === "string" && !!name.trim() && name !== "." && name !== ".." && name.length <= 255 && !/[\\/:\x00-\x1f]/.test(name);
}

export function attachment(id: string, name: string): Attachment {
  if (!attachmentId.test(id) || !validAttachmentName(name)) throw new Error("Invalid attachment");
  return { id, name, path: `.octave/attachments/${id}/${name}` };
}

/** Keep the existing on-disk draft and prompt format. Only the body is editable. */
export function splitAttachments(draft: string) {
  const files: Attachment[] = [];
  if (!draft.includes("Attachment:")) return { body: draft, files };
  const lines = draft.split("\n");
  const body = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('Attachment: "')) return true;
    try {
      const path: string = JSON.parse(trimmed.slice("Attachment: ".length));
      const [root, folder, id, name, extra] = path.split("/");
      if (root !== ".octave" || folder !== "attachments" || !id || !name || extra !== undefined) return true;
      files.push(attachment(id, name));
      return false;
    } catch {
      return true;
    }
  });
  return { body: body.join("\n"), files };
}

/** The words to name a message after. A message with only attachments is named after the first file. */
export function titleSource(text: string) {
  const { body, files } = splitAttachments(text);
  return body.trim() || files[0]?.name || text;
}

export function withAttachments(body: string, files: Attachment[]) {
  return [body, ...files.map(({ path }) => `Attachment: ${JSON.stringify(path)}`)].filter(Boolean).join("\n");
}
