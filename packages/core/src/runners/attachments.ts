import { createHash } from "node:crypto";
import type { Attachment, UndeliveredAttachment } from "@octave/contracts";
import { RunnerStorageError, type CommandRunner } from "./command.ts";

/** Large enough that few connections are needed, and small enough that a slow one gets it through in time. */
const partBytes = 4 * 1024 * 1024;

/** A confirmed failure that another try cannot change. A lost connection is none. */
export class AttachmentError extends Error {
  readonly attachment: UndeliveredAttachment;

  constructor(name: string, reason: UndeliveredAttachment["reason"]) {
    super("The attachment was not delivered: " + reason);
    this.attachment = { name, reason };
  }
}

/** A full disk can already refuse the checkout, and then the files of the message have no place either. */
export function undeliveredBy(error: unknown, files: readonly Attachment[] = []): UndeliveredAttachment | undefined {
  if (error instanceof AttachmentError) return error.attachment;
  return error instanceof RunnerStorageError && files[0] ? { name: files[0].name, reason: "refused" } : undefined;
}

interface Delivery {
  host: Pick<CommandRunner, "attach">;
  session: string;
  brainstorm: boolean;
  files: readonly Attachment[];
  /** The bytes as they are on this Mac. Fails when the file is gone. */
  read: ((file: Attachment) => Promise<Buffer>) | undefined;
  /** False ends the delivery between two parts. */
  current: () => boolean;
  onProgress: () => void;
}

/**
 * Puts the files of a message where its text says they are. After a lost connection, the same call goes on with what is missing.
 * Returns false when the files are not wanted any more.
 */
export async function deliverAttachments({ host, session, brainstorm, files, read, current, onProgress }: Delivery) {
  for (const attachment of files) {
    const { id, name } = attachment;
    const bytes = await read?.(attachment).catch(() => undefined);
    if (!bytes) throw new AttachmentError(name, "missing");
    if (!host.attach) throw new Error("Missing attachment support");
    const file = { attachment: id, name, size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"), brainstorm };
    let part: { offset: number; bytes: string } | undefined;
    while (true) {
      if (!current()) return false;
      const answer = await host.attach(session, { ...file, ...part });
      if ("problem" in answer) throw new AttachmentError(name, answer.problem);
      onProgress();
      if (answer.complete) break;
      const { received } = answer;
      // It did not take the last part. The next look asks what is there.
      if (part && received <= part.offset) throw new Error("The runner did not keep a part of an attachment");
      part = { offset: received, bytes: bytes.subarray(received, received + partBytes).toString("base64") };
    }
  }
  return current();
}
