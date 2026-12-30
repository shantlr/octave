import { expect, test } from "vitest";
import { toggleReply, withReplies } from "../src/renderer/conversation/selected-replies.ts";
import { initialState, reduce } from "../src/renderer/workspace-state.ts";

const choices = ["Above the list", "In the sidebar", "Check phones"];

test("each reply toggles alone, in the order of the offer", () => {
  let selected = toggleReply([], choices, "Check phones");
  selected = toggleReply(selected, choices, "Above the list");
  expect(selected).toEqual(["Above the list", "Check phones"]);
  expect(toggleReply(selected, choices, "In the sidebar")).toEqual(choices);
  expect(toggleReply(selected, choices, "Above the list")).toEqual(["Check phones"]);
  expect(toggleReply(["From before"], choices, "In the sidebar")).toEqual(["From before", "In the sidebar"]);
});

test("replies and text become one message", () => {
  expect(withReplies([], "Only text")).toBe("Only text");
  expect(withReplies(["Check phones"], "")).toBe("Check phones");
  expect(withReplies(["Above the list", "Check phones"], "  ")).toBe("Above the list. Check phones");
  expect(withReplies(["Why not?", "Check phones"], "Soon")).toBe("Why not? Check phones\n\nSoon");
});

test("each discussion has its own selection", () => {
  const select = (state: typeof initialState, discussionId: string, labels: string[]) => reduce(state, { type: "replies-selected", discussionId, labels });
  const state = select(select(initialState, "a", ["One"]), "b", ["Two"]);
  expect(state.selectedReplies).toEqual({ a: ["One"], b: ["Two"] });
  expect(select(state, "a", []).selectedReplies).toEqual({ b: ["Two"] });
});
