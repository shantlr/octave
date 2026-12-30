import type { CommandReader } from "./ideas.ts";

/** Where a text is written before there is a session or an idea for it. Each project and purpose keeps its own, and a quick fix also keeps it by the session it was asked for in. */
export type PromptPlace =
  | { type: "discussion" | "implementation" | "idea"; projectId: string }
  | { type: "quick-fix"; projectId: string; /** `null` from the menu of a project. */ discussionId: string | null };

/** The prompt that became an implementation. Exactly this text leaves its place when the launch is accepted. */
export interface SubmittedPrompt {
  place: PromptPlace;
  text: string;
}

export type LoadDraftResult = { status: "loaded"; text: string } | { status: "rejected"; reason: "unknown-discussion" | "unknown-project" };
export type SavePromptResult = { status: "saved" } | { status: "rejected"; reason: "unknown-discussion" | "unknown-project" };

export type PromptCommand =
  | { type: "prompt.get"; place: PromptPlace }
  | { type: "prompt.save"; place: PromptPlace; text: string }
  /** Makes it the draft of a session in one step, so it is never lost in between. Newer words stay where they are. */
  | { type: "prompt.move"; place: PromptPlace; discussionId: string; text: string };

export interface PromptResults {
  "prompt.get": LoadDraftResult;
  "prompt.save": SavePromptResult;
  "prompt.move": SavePromptResult;
}

export interface PromptBridge {
  get(place: PromptPlace): Promise<LoadDraftResult>;
  save(place: PromptPlace, text: string): Promise<SavePromptResult>;
  move(place: PromptPlace, discussionId: string, text: string): Promise<SavePromptResult>;
}

export function parsePromptPlace(value: unknown, read: CommandReader): PromptPlace {
  const { type, projectId, discussionId } = read.object(value, "type", "projectId", "discussionId");
  const project = read.id(projectId, "projectId");
  if (type === "quick-fix") return { type, projectId: project, discussionId: discussionId === null ? null : read.id(discussionId, "discussionId") };
  if ((type !== "discussion" && type !== "implementation" && type !== "idea") || discussionId !== undefined) return read.refuse("Invalid place");
  return { type, projectId: project };
}

export function parseSubmittedPrompt(value: unknown, read: CommandReader): SubmittedPrompt {
  const { place, text } = read.object(value, "place", "text");
  return { place: parsePromptPlace(place, read), text: read.text(text, "text") };
}

/** Undefined when the command belongs to another part of Octave. */
export function parsePromptCommand(input: Record<string, unknown>, read: CommandReader): PromptCommand | undefined {
  const place = () => parsePromptPlace(input["place"], read);
  switch (input["type"]) {
    case "prompt.get":
      read.fields("place");
      return { type: "prompt.get", place: place() };
    case "prompt.save":
      read.fields("place", "text");
      return { type: "prompt.save", place: place(), text: read.text(input["text"], "text") };
    case "prompt.move":
      read.fields("place", "discussionId", "text");
      return { type: "prompt.move", place: place(), discussionId: read.id(input["discussionId"], "discussionId"), text: read.text(input["text"], "text") };
    default:
      return undefined;
  }
}
