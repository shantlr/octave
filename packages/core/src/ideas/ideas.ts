import { randomUUID } from "node:crypto";
import { isLive, maxMessageLength, renderIdeas, type Entry, type Idea, type IdeaSource, type IdeasCommand, type IdeasResults, type IdeaSuggestion, type WorkspaceChange } from "@octave/contracts";
import type { Store } from "../store.ts";
import type { IdeaStore } from "./store.ts";
import { propose, readSentences, topicOf } from "./suggest.ts";

interface IdeasOptions {
  store: Store;
  /** Saves everything `work` does together, and then tells the windows. */
  accept: (work: () => WorkspaceChange[]) => { status: "accepted" };
  /** Part of the change that is being made. */
  addDiscussion: (id: string, projectId: string) => WorkspaceChange;
}

/** Notes of a project, the discussions they started, and suggestions from its own messages. Never contacts an agent. */
export class Ideas {
  readonly #options: IdeasOptions;
  readonly #ideas: IdeaStore;

  constructor(options: IdeasOptions) {
    this.#options = options;
    this.#ideas = options.store.ideas;
  }

  handle(command: IdeasCommand): IdeasResults[IdeasCommand["type"]] {
    const { accept } = this.#options;
    switch (command.type) {
      case "idea.save":
        return this.#save(command);
      case "idea.capture":
        return this.#capture(command);
      case "idea.remove":
      case "idea.restore": {
        const { ideaId } = command;
        if (!this.#ideas.find(ideaId)) return { status: "rejected", reason: "unknown-idea" };
        return accept(() => {
          const isRemoved = command.type === "idea.remove";
          this.#ideas.setRemovedAt(ideaId, isRemoved ? new Date().toISOString() : null);
          const settled = this.#ideas.settledBy(ideaId).filter(({ status }) => status === (isRemoved ? "saved" : "pending"));
          return [this.#changed(ideaId), ...settled.map((suggestion) => this.#update({ ...suggestion, status: isRemoved ? "pending" : "saved" }))];
        });
      }
      case "idea.start":
        return this.#start(command);
      case "suggestion.save":
        return this.#saveSuggestions(command);
      case "suggestion.dismiss":
      case "suggestion.restore": {
        const suggestion = this.#ideas.findSuggestion(command.suggestionId);
        if (!suggestion) return { status: "rejected", reason: "unknown-suggestion" };
        if (suggestion.status === "saved") return { status: "rejected", reason: "already-decided" };
        return accept(() => [this.#update({ ...suggestion, status: command.type === "suggestion.dismiss" ? "dismissed" : "pending" })]);
      }
      case "ideas.resize":
        this.#ideas.savePaneWidth(command.width);
        return null;
    }
  }

  /** Reads messages that a change just added or finished. Runs inside that change, so a crash cannot come between them. */
  observe(changes: readonly WorkspaceChange[]): WorkspaceChange[] {
    return changes.flatMap((change) => {
      if (change.type === "entry.added" && change.entry.role === "user") return this.#read([change.entry]);
      if (change.type === "run.changed" && !isLive(change.run.status)) return this.#read(this.#ideas.unreadOf(change.run.id));
      return [];
    });
  }

  /** Messages from before Octave had suggestions. */
  catchUp() {
    this.#read(this.#ideas.unread());
  }

  #save({ ideaId, projectId, text, source }: Extract<IdeasCommand, { type: "idea.save" }>): IdeasResults["idea.save"] {
    if (!this.#options.store.findProject(projectId)) return { status: "rejected", reason: "unknown-project" };
    const existing = this.#ideas.find(ideaId);
    if (existing && existing.projectId !== projectId) return { status: "rejected", reason: "unknown-idea" };
    if (!existing && source && !this.#isIn(projectId, source)) return { status: "rejected", reason: "unknown-source" };
    return this.#options.accept(() => {
      if (existing) {
        this.#ideas.setText(ideaId, text);
        return [this.#changed(ideaId)];
      }
      const sources = source ? [source] : [];
      this.#ideas.add(newIdea({ id: ideaId, projectId, text, sources }));
      return [this.#changed(ideaId), ...this.#settle(ideaId, projectId, sources)];
    });
  }

  /** The note and its empty draft are saved together, so a crash can neither lose the words nor offer them twice. */
  #capture({ ideaId, projectId, text }: Extract<IdeasCommand, { type: "idea.capture" }>): IdeasResults["idea.capture"] {
    const { store, accept } = this.#options;
    if (!store.findProject(projectId)) return { status: "rejected", reason: "unknown-project" };
    if (text.trim() === "") return { status: "rejected", reason: "empty-idea" };
    const existing = this.#ideas.find(ideaId);
    if (existing && existing.projectId !== projectId) return { status: "rejected", reason: "unknown-idea" };
    return accept(() => {
      // The answer to an earlier try got lost.
      if (existing) this.#ideas.setText(ideaId, text);
      else this.#ideas.add(newIdea({ id: ideaId, projectId, text, sources: [] }));
      store.clearSubmittedPrompt({ place: { type: "idea", projectId }, text });
      return [this.#changed(ideaId)];
    });
  }

  /** A passage that was just saved by hand needs no suggestion any more. */
  #settle(ideaId: string, projectId: string, sources: IdeaSource[]): WorkspaceChange[] {
    return topicsOf(sources.map(({ quote }) => quote)).flatMap((topic) => {
      const suggestion = this.#ideas.findTopic(projectId, topic);
      if (suggestion?.status !== "pending") return [];
      this.#ideas.settle(suggestion.id, ideaId);
      return [this.#update({ ...suggestion, status: "saved" })];
    });
  }

  /** The draft is saved together with the discussion. Until it is sent, nothing can be lost. */
  #start({ discussionId, projectId, ideaIds }: Extract<IdeasCommand, { type: "idea.start" }>): IdeasResults["idea.start"] {
    const { store, accept, addDiscussion } = this.#options;
    if (!store.findProject(projectId)) return { status: "rejected", reason: "unknown-project" };
    const ideas = ideaIds.map((id) => this.#ideas.find(id));
    if (!ideas.every((idea) => idea !== undefined && idea.projectId === projectId && !idea.isRemoved)) return { status: "rejected", reason: "unknown-idea" };
    const texts = (ideas as Idea[]).map(({ text }) => text);
    if (texts.some((text) => text.trim() === "")) return { status: "rejected", reason: "empty-idea" };
    const text = renderIdeas(texts);
    if (text.length > maxMessageLength) return { status: "rejected", reason: "too-long" };
    if (store.hasDiscussion(discussionId)) return { status: "rejected", reason: "id-conflict" };
    accept(() => {
      const links = ideaIds.map((ideaId) => ({ ideaId, discussionId }));
      const discussion = addDiscussion(discussionId, projectId);
      for (const link of links) this.#ideas.link(link);
      store.saveDraft(discussionId, text);
      return [discussion, { type: "ideas.linked", links }];
    });
    return { status: "accepted", text };
  }

  #saveSuggestions({ projectId, items }: Extract<IdeasCommand, { type: "suggestion.save" }>): IdeasResults["suggestion.save"] {
    const chosen = items.map(({ suggestionId, ideaId }) => ({ suggestion: this.#ideas.findSuggestion(suggestionId), ideaId }));
    if (!chosen.every(({ suggestion }) => suggestion?.projectId === projectId)) return { status: "rejected", reason: "unknown-suggestion" };
    if (chosen.some(({ suggestion }) => suggestion!.status !== "pending")) return { status: "rejected", reason: "already-decided" };
    if (chosen.some(({ ideaId }) => this.#ideas.find(ideaId))) return { status: "rejected", reason: "id-conflict" };
    return this.#options.accept(() =>
      chosen.flatMap(({ suggestion, ideaId }) => {
        const { text, sources } = suggestion!;
        this.#ideas.add(newIdea({ id: ideaId, projectId, text, sources }));
        // An earlier note that was removed has no say in it any more.
        this.#ideas.settle(suggestion!.id, null);
        return [this.#changed(ideaId), this.#update({ ...suggestion!, status: "saved" })];
      }),
    );
  }

  #read(entries: Entry[]): WorkspaceChange[] {
    return entries.flatMap((entry) => {
      if (!this.#ideas.markRead(entry.id)) return [];
      const previous = this.#ideas.previous(entry);
      // The message that notes were sent with. Its thoughts are already kept.
      if (!previous && this.#ideas.isStartedFromIdea(entry.discussionId)) return [];
      // Also for a discussion that other projects show. Its words belong to its home.
      const discussion = this.#options.store.findDiscussion(entry.discussionId)!;
      if (discussion.octie) return [];
      const projectId = discussion.homeProjectId;
      const proposals = propose(entry, previous);
      if (proposals.length === 0) return [];
      return proposals.flatMap(({ text, topic, passages }) => {
        const sources = passages.map(({ entryId, quote }): IdeaSource => ({
          discussionId: entry.discussionId, entryId, quote, start: null, via: "Live",
          raisedBy: (entryId === entry.id ? entry : previous)?.role === "user" ? "You" : "Octave",
        }));
        return this.#merge(projectId, topic, text, sources);
      });
    });
  }

  contribute(projectId: string, goal: string, source: IdeaSource, match?: string) {
    const topic = topicOf(goal);
    if (!topic) throw new Error("Missing goal");
    this.#options.accept(() => this.#merge(projectId, topic, goal, [source], match));
  }

  #merge(projectId: string, topic: string, text: string, sources: IdeaSource[], match?: string): WorkspaceChange[] {
    const notes = this.#ideas.ofProject(projectId);
    const matches = (item: Idea | IdeaSuggestion) => topicsOf([item.text, ...item.sources.map(s => s.goal ?? s.quote)]).includes(topic);
    const note = match ? notes.find(n => n.id === match) : notes.find(matches);
    if (note?.isRemoved) return [];
    const existing = match ? this.#ideas.findSuggestion(match) : this.#ideas.findTopic(projectId, topic)
      ?? this.#ideas.suggestionsOf(projectId).find(matches);
    const append = (old: IdeaSource[]) => {
      const result = [...old];
      for (const source of sources) {
        const index = result.findIndex(s => s.entryId === source.entryId &&
          (s.quote === source.quote || s.quote.includes(source.quote) || source.quote.includes(s.quote)) &&
          s.raisedBy === source.raisedBy && s.discussionId === source.discussionId &&
          (s.start === null || source.start === null ||
            (s.start + s.quote.length > source.start && source.start + source.quote.length > s.start)));
        if (index < 0) result.push(source);
        else if (!result[index]!.benefit && source.benefit) result[index] = { ...source, ...result[index]! };
      }
      return result;
    };
    if (note) {
      this.#ideas.setSources(note.id, append(note.sources));
      return [this.#changed(note.id)];
    }
    if (existing && existing.projectId === projectId && existing.status !== "saved") {
      const enriched = sources.some(s => s.benefit) && !existing.sources.some(s => s.benefit);
      return [this.#update({ ...existing, text: enriched ? text : existing.text, sources: append(existing.sources) })];
    }
    if (match) throw new Error("Unknown match");
    if (existing) return [];
    const suggestion: IdeaSuggestion = { id: `suggestion-${randomUUID()}`, projectId, text, sources, status: "pending" };
    this.#ideas.addSuggestion(suggestion, topic);
    return [{ type: "suggestion.changed", suggestion }];
  }

  #isIn(projectId: string, { discussionId, entryId }: IdeaSource) {
    const { store } = this.#options;
    return store.findDiscussion(discussionId)?.homeProjectId === projectId && (entryId === null || store.findEntry(entryId)?.discussionId === discussionId);
  }

  #changed(ideaId: string): WorkspaceChange {
    return { type: "idea.changed", idea: this.#ideas.find(ideaId)! };
  }

  #update(suggestion: IdeaSuggestion): WorkspaceChange {
    this.#ideas.updateSuggestion(suggestion);
    return { type: "suggestion.changed", suggestion };
  }
}

const newIdea = (idea: Pick<Idea, "id" | "projectId" | "text" | "sources">): Idea => ({ ...idea, createdAt: new Date().toISOString(), isRemoved: false });

const topicsOf = (texts: string[]) => texts.flatMap((text) => [topicOf(text), ...readSentences({ role: "user", text }).map((sentence) => topicOf(sentence.text))]).filter((topic) => topic !== "");
