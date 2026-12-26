import { directionLetter, isLive, type ArtifactReference, type DesignDirection, type DesignDocument, type DesignPlace, type DesignRevision, type DesignsCommand, type DesignsResults, type WorkspaceChange } from "@octave/contracts";
import type { Store } from "../store.ts";
import type { DesignStore } from "./store.ts";

interface DesignsOptions {
  store: Store;
  /** Saves everything `work` does together, and then tells the windows. */
  accept: (work: () => WorkspaceChange[]) => { status: "accepted" };
}

/** Mockups of a discussion. Never contacts an agent, and never reads or runs the markup. */
export class Designs {
  readonly #options: DesignsOptions;
  readonly #designs: DesignStore;

  constructor(options: DesignsOptions) {
    this.#options = options;
    this.#designs = options.store.designs;
  }

  handle(command: DesignsCommand): DesignsResults[DesignsCommand["type"]] {
    switch (command.type) {
      case "design.add":
        return this.#add(command);
      case "design.branch": {
        const { revisionId, fromId } = command;
        const from = this.#designs.find(fromId);
        if (!from) return { status: "rejected", reason: "unknown-base" };
        const existing = this.#designs.find(revisionId);
        if (existing) return existing.parentId === fromId && existing.source.kind === "branch" ? { status: "accepted", revisionId } : { status: "rejected", reason: "id-conflict" };
        return this.#save({ id: revisionId, discussionId: from.discussionId, title: from.title, source: { kind: "branch" }, html: this.#designs.html(fromId)!, place: { type: "branch", baseId: fromId } });
      }
      case "design.approve":
        return this.#approve(command);
      case "design.get": {
        const design = this.find(command.revisionId);
        return design ? { status: "loaded", design } : { status: "rejected", reason: "unknown-revision" };
      }
      case "studio.resize":
        this.#designs.savePaneWidth(command.width);
        return null;
    }
  }

  /** The same for as long as the profile exists, whatever is made or approved later. Only `isApproved` can change. */
  find(revisionId: string): DesignDocument | undefined {
    const revision = this.#designs.find(revisionId);
    if (!revision) return undefined;
    return { ...revision, label: this.#label(revision), html: this.#designs.html(revisionId)!, isApproved: this.#designs.lastApproval(revision.discussionId)?.revisionId === revisionId };
  }

  /** Whether a brief of this discussion may name it. It has to be of the same discussion and approved at some time, because a later approval does not take a design out of a brief. */
  mayJoin(discussionId: string, { id, label, revision: revisionId }: ArtifactReference) {
    const revision = revisionId === null ? undefined : this.#designs.find(revisionId);
    return revision !== undefined && revision.discussionId === discussionId && revision.directionId === id && this.#label(revision) === label && this.#designs.wasApproved(revision.id);
  }

  #label({ discussionId, directionId, number }: DesignRevision) {
    const { position } = this.#designs.directions(discussionId).find(({ id }) => id === directionId)!;
    return `${directionLetter(position)}${number}`;
  }

  #add({ revisionId, discussionId, title, html, source, place }: Extract<DesignsCommand, { type: "design.add" }>): DesignsResults["design.add"] {
    const { store } = this.#options;
    if (!store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
    const existing = this.#designs.find(revisionId);
    if (existing) return existing.discussionId === discussionId && this.#designs.html(revisionId) === html ? { status: "accepted", revisionId } : { status: "rejected", reason: "id-conflict" };
    if (source.kind === "reply") {
      const entry = store.findEntry(source.entryId);
      // A reply that still grows could change under the revision.
      if (entry?.role !== "agent" || entry.discussionId !== discussionId || isLive(store.findRun(entry.runId)!.status)) return { status: "rejected", reason: "unknown-source" };
      const opened = this.#designs.findBlock(source.entryId, source.block);
      if (opened) return { status: "accepted", revisionId: opened.id };
    }
    if (place.type !== "separate" && this.#designs.find(place.baseId)?.discussionId !== discussionId) return { status: "rejected", reason: "unknown-base" };
    return this.#save({ id: revisionId, discussionId, title, source, html, place });
  }

  #save({ html, place, ...added }: Pick<DesignRevision, "id" | "discussionId" | "title" | "source"> & { html: string; place: DesignPlace }): { status: "accepted"; revisionId: string } {
    const base = place.type === "separate" ? undefined : this.#designs.find(place.baseId)!;
    this.#options.accept(() => {
      const direction: DesignDirection | null = place.type === "iterate" ? null : { id: `direction-${added.id}`, discussionId: added.discussionId, position: this.#designs.directions(added.discussionId).length };
      if (direction) this.#designs.addDirection(direction);
      const directionId = direction?.id ?? base!.directionId;
      const revision: DesignRevision = { ...added, directionId, number: this.#designs.lastNumber(directionId) + 1, parentId: base?.id ?? null, createdAt: new Date().toISOString() };
      this.#designs.add(revision, html);
      return [{ type: "design.added", revision, direction }];
    });
    return { status: "accepted", revisionId: added.id };
  }

  #approve({ approvalId, revisionId }: Extract<DesignsCommand, { type: "design.approve" }>): DesignsResults["design.approve"] {
    const revision = this.#designs.find(revisionId);
    if (!revision) return { status: "rejected", reason: "unknown-revision" };
    const existing = this.#designs.findApproval(approvalId);
    if (existing) return existing.revisionId === revisionId ? { status: "accepted" } : { status: "rejected", reason: "id-conflict" };
    const { discussionId } = revision;
    // Approving what is approved already would only repeat a line in the discussion.
    if (this.#designs.lastApproval(discussionId)?.revisionId === revisionId) return { status: "accepted" };
    return this.#options.accept(() => {
      const approval = { id: approvalId, discussionId, revisionId, afterRunId: this.#designs.lastRunId(discussionId), createdAt: new Date().toISOString() };
      this.#designs.approve(approval);
      return [{ type: "design.approved", approval }];
    });
  }
}
