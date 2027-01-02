/** Where a note came from. It never changes, whatever happens to the note. */
export interface IdeaSource {
  discussionId: string;
  /** The message. `null` when the discussion had none yet. */
  entryId: string | null;
  /** The words as they were shown. Empty for a thought that was written beside the conversation. */
  quote: string;
  raisedBy?: "You" | "Octave";
  via?: "Live" | "Reflection";
  goal?: string;
  benefit?: string;
  /** Where the quote starts in the message as it is shown. `null` when only the words are known. */
  start: number | null;
}

/** An editable note of one project. It stays after every discussion about it. */
export interface Idea {
  id: string;
  projectId: string;
  text: string;
  sources: IdeaSource[];
  /** ISO time. */
  createdAt: string;
  isRemoved: boolean;
}

/** A discussion that was started from a note. */
export interface IdeaLink {
  ideaId: string;
  discussionId: string;
}

/** A proposal with evidence in this project's messages. */
export interface IdeaSuggestion {
  id: string;
  projectId: string;
  text: string;
  sources: IdeaSource[];
  status: "pending" | "dismissed" | "saved";
}

export interface IdeasSnapshot {
  notes: Idea[];
  links: IdeaLink[];
  /** Without the saved ones. */
  suggestions: IdeaSuggestion[];
  paneWidth: number;
}

export const ideaPaneWidths = { min: 240, max: 640, initial: 360 } as const;

export type IdeasChange =
  | { type: "idea.changed"; idea: Idea }
  | { type: "ideas.linked"; links: IdeaLink[] }
  | { type: "suggestion.changed"; suggestion: IdeaSuggestion };

export type IdeasCommand =
  /** Creates the note, or changes its text. The source only counts the first time. */
  | { type: "idea.save"; ideaId: string; projectId: string; text: string; source: IdeaSource | null }
  /** Makes the idea draft of a project a note. The draft empties in the same step, unless it has newer words by then. */
  | { type: "idea.capture"; ideaId: string; projectId: string; text: string }
  | { type: "idea.remove"; ideaId: string }
  | { type: "idea.restore"; ideaId: string }
  /** Creates a discussion with the notes as its draft. Sending the draft is an ordinary `message.submit`. */
  | { type: "idea.start"; discussionId: string; projectId: string; ideaIds: string[] }
  | { type: "suggestion.save"; projectId: string; items: { suggestionId: string; ideaId: string }[] }
  | { type: "suggestion.dismiss"; suggestionId: string }
  | { type: "suggestion.restore"; suggestionId: string }
  | { type: "ideas.resize"; width: number };

type Result<Reason extends string> = { status: "accepted" } | { status: "rejected"; reason: Reason };

export interface IdeasResults {
  "idea.save": Result<"unknown-project" | "unknown-idea" | "unknown-source">;
  "idea.capture": Result<"unknown-project" | "unknown-idea" | "empty-idea">;
  "idea.remove": Result<"unknown-idea">;
  "idea.restore": Result<"unknown-idea">;
  "idea.start": { status: "accepted"; text: string } | { status: "rejected"; reason: "unknown-project" | "unknown-idea" | "empty-idea" | "too-long" | "id-conflict" };
  "suggestion.save": Result<"unknown-suggestion" | "already-decided" | "id-conflict">;
  "suggestion.dismiss": Result<"unknown-suggestion" | "already-decided">;
  "suggestion.restore": Result<"unknown-suggestion" | "already-decided">;
  "ideas.resize": null;
}

/** The Ideas of one project as they were after the event `sequence`. */
export type ProjectIdeas = Omit<IdeasSnapshot, "paneWidth"> & { sequence: number };

export interface IdeasBridge {
  get(projectId: string): Promise<ProjectIdeas>;
  save(ideaId: string, projectId: string, text: string, source: IdeaSource | null): Promise<IdeasResults["idea.save"]>;
  capture(ideaId: string, projectId: string, text: string): Promise<IdeasResults["idea.capture"]>;
  remove(ideaId: string): Promise<IdeasResults["idea.remove"]>;
  restore(ideaId: string): Promise<IdeasResults["idea.restore"]>;
  start(discussionId: string, projectId: string, ideaIds: string[]): Promise<IdeasResults["idea.start"]>;
  saveSuggestions(projectId: string, items: { suggestionId: string; ideaId: string }[]): Promise<IdeasResults["suggestion.save"]>;
  dismissSuggestion(suggestionId: string): Promise<IdeasResults["suggestion.dismiss"]>;
  restoreSuggestion(suggestionId: string): Promise<IdeasResults["suggestion.restore"]>;
  savePaneWidth(width: number): Promise<null>;
}

/** The message that starts a discussion. The first line of the first note comes first, because it names the discussion. */
export function renderIdeas(texts: readonly string[]) {
  return [...texts.map((text) => text.trim()), texts.length === 1 ? "Help me explore this idea." : "Help me explore these ideas together."].join(texts.length === 1 ? "\n\n" : "\n\n---\n\n");
}

/** The first line with words, for lists. */
export function ideaTitle(text: string) {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "");
  return line === undefined ? "Empty note" : line.trim().replace(/^(?:#{1,6}|[-*+])\s+/, "").slice(0, 200);
}

/** Every word of the search has to be in the note or in one of its passages. */
export function matchesSearch({ text, sources }: Pick<Idea, "text" | "sources">, search: string) {
  const fold = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
  const content = fold([text, ...sources.map(({ quote }) => quote)].join("\n"));
  return fold(search).split(/\s+/).every((word) => content.includes(word));
}

const maxSelection = 100;

/** The checks that all commands share. They throw when a value is not valid. */
export interface CommandReader {
  fields: (...names: string[]) => void;
  id: (value: unknown, name: string) => string;
  text: (value: unknown, name: string) => string;
  object: (value: unknown, ...names: string[]) => Record<string, unknown>;
  count: (value: unknown, name: string, least: number) => number;
  refuse: (reason: string) => never;
}

/** Undefined when the command belongs to another part of Octave. */
export function parseIdeasCommand(input: Record<string, unknown>, read: CommandReader): IdeasCommand | undefined {
  const list = <Item>(value: unknown, name: string, parse: (item: unknown) => Item) => (Array.isArray(value) && value.length > 0 && value.length <= maxSelection ? value.map(parse) : read.refuse(`Invalid ${name}`));
  switch (input["type"]) {
    case "idea.save": {
      read.fields("ideaId", "projectId", "text", "source");
      return { type: "idea.save", ideaId: read.id(input["ideaId"], "ideaId"), projectId: read.id(input["projectId"], "projectId"), text: read.text(input["text"], "text"), source: input["source"] === null ? null : parseSource(input["source"], read) };
    }
    case "idea.capture":
      read.fields("ideaId", "projectId", "text");
      return { type: "idea.capture", ideaId: read.id(input["ideaId"], "ideaId"), projectId: read.id(input["projectId"], "projectId"), text: read.text(input["text"], "text") };
    case "idea.remove":
    case "idea.restore":
      read.fields("ideaId");
      return { type: input["type"], ideaId: read.id(input["ideaId"], "ideaId") };
    case "idea.start":
      read.fields("discussionId", "projectId", "ideaIds");
      return { type: "idea.start", discussionId: read.id(input["discussionId"], "discussionId"), projectId: read.id(input["projectId"], "projectId"), ideaIds: [...new Set(list(input["ideaIds"], "ideaIds", (value) => read.id(value, "ideaIds")))] };
    case "suggestion.save": {
      read.fields("projectId", "items");
      const items = list(input["items"], "items", (value) => {
        const item = read.object(value, "suggestionId", "ideaId");
        return { suggestionId: read.id(item["suggestionId"], "suggestionId"), ideaId: read.id(item["ideaId"], "ideaId") };
      });
      // One note for each suggestion, so neither may repeat.
      if (new Set(items.map(({ ideaId }) => ideaId)).size < items.length || new Set(items.map(({ suggestionId }) => suggestionId)).size < items.length) read.refuse("Repeated item");
      return { type: "suggestion.save", projectId: read.id(input["projectId"], "projectId"), items };
    }
    case "suggestion.dismiss":
    case "suggestion.restore":
      read.fields("suggestionId");
      return { type: input["type"], suggestionId: read.id(input["suggestionId"], "suggestionId") };
    case "ideas.resize": {
      read.fields("width");
      const width = read.count(input["width"], "width", ideaPaneWidths.min);
      if (width > ideaPaneWidths.max) read.refuse("Invalid width");
      return { type: "ideas.resize", width };
    }
    default:
      return undefined;
  }
}

function parseSource(value: unknown, read: CommandReader): IdeaSource {
  const input = read.object(value, "discussionId", "entryId", "quote", "start");
  return {
    discussionId: read.id(input["discussionId"], "discussionId"),
    entryId: input["entryId"] === null ? null : read.id(input["entryId"], "entryId"),
    quote: read.text(input["quote"], "quote"),
    start: input["start"] === null ? null : read.count(input["start"], "start", 0),
  };
}
