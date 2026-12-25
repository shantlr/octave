import { expect, test } from "vitest";
import { forgetSubmission, submissionFor } from "../src/renderer/submissions.ts";

test("a message keeps its ID until it was answered, in each discussion by itself", () => {
  const id = submissionFor("a", "Hello");
  expect(submissionFor("b", "Hello")).not.toBe(id);
  // Another discussion was opened in between, and the answer got lost.
  expect(submissionFor("a", "Hello")).toBe(id);
  const changed = submissionFor("a", "Hello!");
  expect(changed).not.toBe(id);
  forgetSubmission("a");
  expect(submissionFor("a", "Hello!")).not.toBe(changed);
});
