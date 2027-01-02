import { expect, test } from "vitest";
import { attachment, splitAttachments, titleSource, withAttachments, InvalidCommandError, maxAttachmentBytes, parseCommand } from "../src/index.ts";

const file = { type: "attachment.save", name: "notes.txt", bytes: new Uint8Array([0, 255]) };

test("attachments accept a single filename and bounded binary data", () => {
  expect(parseCommand(file)).toEqual(file);
  for (const name of ["", ".", "..", "../notes", "a\\b", "a:b", "a\0b", "a\nb"]) {
    expect(() => parseCommand({ ...file, name })).toThrow(InvalidCommandError);
  }
  for (const bytes of ["text", [1], new Uint8Array(maxAttachmentBytes + 1)]) {
    expect(() => parseCommand({ ...file, bytes })).toThrow(InvalidCommandError);
  }
});

test("a stored attachment is named by its id and filename only", () => {
  const stored = { type: "attachment.load", attachmentId: "4a1f0e2e-2d7f-4efb-8db9-7438c19bb999", name: "layout.png" };
  expect(parseCommand(stored)).toEqual(stored);
  expect(parseCommand({ ...stored, type: "attachment.preview" })).toEqual({ ...stored, type: "attachment.preview" });
  for (const change of [{ attachmentId: ".." }, { attachmentId: `${stored.attachmentId}/..` }, { name: "../layout.png" }, { name: ".." }, { path: "/tmp" }]) {
    expect(() => parseCommand({ ...stored, ...change })).toThrow(InvalidCommandError);
  }
});

test("attachment names and multiline text round trip independently", () => {
  const files = [attachment("4a1f0e2e-2d7f-4efb-8db9-7438c19bb999", 'report "final".pdf')];
  for (const body of ["", "hello", "one\n\ntwo\n", "Attachment: unrelated prose"]) {
    expect(splitAttachments(withAttachments(body, files))).toEqual({ body, files });
  }
});

test("a message is named after its words, or its first file without any", () => {
  const files = [attachment("4a1f0e2e-2d7f-4efb-8db9-7438c19bb999", "layout.png"), attachment("4a1f0e2e-2d7f-4efb-8db9-7438c19bb998", "notes.txt")];
  expect(titleSource(withAttachments("Compare these", files))).toBe("Compare these");
  expect(titleSource(withAttachments("", files))).toBe("layout.png");
  expect(titleSource("Attachment: unrelated prose")).toBe("Attachment: unrelated prose");
});
