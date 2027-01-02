import { withAccount, designFlows, directionLetter, isSamePhoneName, type ArtifactReference, type DesignComment, type DesignDirection, type DesignDocument, type DesignPlace, type DesignRevision, type DesignsCommand, type DesignsResults, type NewDesignComment, type StudioMap, type TweakCommit, type WorkspaceChange, withoutSelectedDesign } from "@octave/contracts";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mockupTool, readChange, variantNote, type Variant } from "./set-aside.ts";
import { brainstormPath, branchStudio, openBrainstorm, scanStudio, studioImages, type StudioPage } from "./workspace.ts";
import type { Store } from "../store.ts";
import type { AgentTool } from "../agent.ts";
import type { DesignStore } from "./store.ts";

const studioId = (discussionId: string, path: string) => "studio-" + createHash("sha256").update(JSON.stringify([discussionId, path])).digest("hex");
const directionOf = (path: string) => /\/v[0-9]+$/.test(path) ? dirname(path) : path;

/** Live pages of the map, those that are being photographed and the one in the preview. */
const maxPreviews = 16;

interface DesignsOptions {
  projectsFolder?: string | undefined;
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

  /** Reconcile one complete inventory. During saves, wait for the final scan before removing missing revisions. */
  sync(discussionId: string, scan: ReturnType<typeof scanStudio>, final = true, runId?: string) {
    const { pages, present, invalid } = scan;
    const store = this.#designs;
    const byPath = new Map(pages.map(page => [page.path, page]));
    const ordered: StudioPage[] = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (path: string): boolean => {
      if (visited.has(path)) return true;
      const page = byPath.get(path);
      if (!page || visiting.has(path)) return false;
      visiting.add(path);
      const valid = !page.parent || visit(page.parent);
      visiting.delete(path);
      if (!valid) {
        invalid.add(path);
        return false;
      }
      ordered.push(page);
      visited.add(path);
      return true;
    };
    for (const page of pages) visit(page.path);

    const previous = store.workspaceRevisions(discussionId);
    const removed = final ? previous.filter(row => !present.has(row.studio!.path)) : [];
    const errors = [...invalid];
    const changedErrors = final && JSON.stringify(store.invalid.get(discussionId) ?? []) !== JSON.stringify(errors);
    const withPage = new Set([...ordered.map(({ path }) => path), ...previous.filter(row => !removed.includes(row)).map(row => row.studio!.path)].map(path => path.split("/")[0]));
    const map = this.#mapWith(discussionId, scan, withPage, final);
    if (!ordered.length && !removed.length && !changedErrors && map === undefined) return;
    this.#options.accept(() => {
      let changed = changedErrors || removed.length > 0;
      if (map !== undefined && store.saveMap(discussionId, map)) changed = true;
      for (const row of removed) store.remove(row.id);
      for (const page of ordered) {
        const id = studioId(discussionId, page.path);
        const existing = store.find(id);
        const base = page.parent ? store.find(studioId(discussionId, page.parent)) : undefined;
        const parentId = base?.id ?? null;
        const iterate = base && directionOf(page.path) === directionOf(base.studio!.path);
        const wasIteration = existing?.number !== undefined && existing.number > 1;
        let directionId = iterate ? base.directionId : !wasIteration ? existing?.directionId : undefined;
        if (!directionId) {
          directionId = `direction-${randomUUID()}`;
          store.addDirection({ id: directionId, discussionId, position: store.nextPosition(discussionId) });
        }
        const sameDirection = existing?.directionId === directionId;
        if (sameDirection && existing.parentId === parentId && existing.studio?.digest === page.digest && existing.title === page.title && JSON.stringify([existing.flows, existing.tweaks, existing.about]) === JSON.stringify([page.flows, page.tweaks, page.about])) continue;
        const number = sameDirection ? existing.number : store.lastNumber(directionId) + 1;
        if (existing) {
          store.move(id, parentId, directionId, number);
        } else {
          store.add({ id, discussionId, directionId, number, parentId, title: page.title, source: { kind: "paste" }, createdAt: new Date().toISOString() }, page.html);
        }
        if (!existing && iterate) store.followTrial(directionId, id);
        const wasContext = existing?.about?.role === "context";
        const isContext = page.about?.role === "context" && !store.isApproved(id);
        // Nobody reviewed it as a proposal. Another page is compared with what the flow showed before.
        if (wasContext && page.about?.role !== "context" && existing!.studio?.digest === page.digest && !store.isApproved(id)) store.forgetReview(id);
        const isTold = JSON.stringify(existing?.about?.review) !== JSON.stringify(page.about?.review);
        const isSeen = store.reviewed(id)?.digest === page.digest;
        const named = isSeen ? [] : isTold ? withAccount(existing?.named ?? [], page.about?.review, runId ?? null) : existing?.named;
        store.refresh(id, page.title, page.html, page.path, page.digest, { ...page, ...(named?.length && { named }) });
        // It has nothing to review, and a later proposal is compared with it.
        if (isContext) store.review(store.find(id)!);
        if (runId) store.recordChange(runId, id, !existing);
        changed = true;
      }
      if (!changed) return [];
      store.pruneDirections(discussionId);
      if (changedErrors) {
        if (errors.length) store.invalid.set(discussionId, errors);
        else store.invalid.delete(discussionId);
      }
      return [this.#synced(discussionId)];
    });
  }

  /** What `map.json` says, and the screens whose page is missing although their files describe them. Undefined when nothing is known. */
  #mapWith(discussionId: string, { map, missing }: ReturnType<typeof scanStudio>, withPage: ReadonlySet<string | undefined>, final: boolean): StudioMap | null | undefined {
    const saved = this.#designs.map(discussionId);
    // While files are being written, a missing one can still come back.
    const isKept = map === undefined || (map === null && !final);
    const file = isKept ? saved && { planned: saved.planned.filter(screen => !screen.missing) } : map;
    const lost = (final ? missing : saved?.planned.filter(screen => screen.missing) ?? []).filter(({ id }) => !withPage.has(id));
    if (isKept && !saved && !lost.length) return undefined;
    if (!file && !lost.length) return null;
    return { planned: [...(file?.planned ?? []).filter(({ id }) => !lost.some(screen => screen.id === id)), ...lost] };
  }

  handle(command: DesignsCommand): DesignsResults[DesignsCommand["type"]] {
    switch (command.type) {
      case "design.add":
        return this.#add(command);
      case "design.branch": {
        const { revisionId, fromId } = command;
        const from = this.#designs.find(fromId);
        if (!from) return { status: "rejected", reason: "unknown-base" };
        if (from.studio) {
          const discussion = this.#options.store.findDiscussion(from.discussionId);
          if (!discussion || discussion.closedAt || !this.#options.projectsFolder) return { status: "rejected", reason: "unknown-base" };
          try {
            const workspace = openBrainstorm(this.#options.projectsFolder, discussion.homeProjectId, discussion.id);
            const path = branchStudio(workspace, from.studio.path, revisionId);
            this.sync(discussion.id, scanStudio(workspace), false);
            const id = studioId(discussion.id, path);
            const copy = this.#designs.find(id);
            if (copy?.parentId === fromId) {
              // The person knows a copy that they made.
              if (this.#isNew(copy)) this.#options.accept(() => {
                this.#designs.review(copy);
                return [this.#synced(discussion.id)];
              });
              return { status: "accepted", revisionId: id };
            }
          } catch {
            // A missing source or an incomplete copy must not create a static fallback.
          }
          return { status: "rejected", reason: "copy-failed" };
        }
        const existing = this.#designs.find(revisionId);
        if (existing) return existing.parentId === fromId && existing.source.kind === "branch" ? { status: "accepted", revisionId } : { status: "rejected", reason: "id-conflict" };
        return this.#save({ id: revisionId, discussionId: from.discussionId, title: from.title, source: { kind: "branch" }, html: this.#designs.html(fromId)!, place: { type: "branch", baseId: fromId } });
      }
      case "design.organize":
        return this.#organize(command);
      case "design.approve":
        return this.#approve(command);
      case "design.set-aside":
        return this.#setAside(command);
      case "design.review": {
        const seen = command.pages.flatMap(({ revisionId, digest }) => {
          const revision = this.#designs.find(revisionId);
          const known = this.#designs.reviewed(revisionId);
          const isCurrent = revision !== undefined && (revision.studio?.digest ?? null) === digest;
          return isCurrent && (known === undefined || known.digest !== digest) ? [revision] : [];
        });
        return this.#options.accept(() => {
          for (const revision of seen) this.#designs.review(revision);
          return [...new Set(seen.map(({ discussionId }) => discussionId))].map((id) => this.#synced(id));
        });
      }
      case "design.answer": {
        const { discussionId, questions } = command;
        if (!this.#options.store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return this.#options.accept(() => {
          for (const question of questions) this.#designs.answer(discussionId, question);
          return [this.#synced(discussionId)];
        });
      }
      case "design.get": {
        const design = this.find(command.revisionId);
        return design ? { status: "loaded", design } : { status: "rejected", reason: "unknown-revision" };
      }
      case "design-comment.save":
        return this.#saveComment(command.comment);
      case "design-comment.remove": {
        const { discussionId, commentId } = command;
        const { store, accept } = this.#options;
        if (!store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return accept(() => (store.designComments.remove(discussionId, commentId) ? [{ type: "comments.removed", commentIds: [commentId] }] : []));
      }
      case "studio.resize":
        this.#designs.savePaneWidth(command.width);
        return null;
      case "question-pane.resize":
        this.#designs.saveQuestionPane(command.side, command.size);
        return null;
      case "phone-size.save": {
        const { size } = command;
        if (this.#designs.phoneSizes().some(({ id, name }) => id !== size.id && isSamePhoneName(name, size.name))) return { status: "rejected", reason: "name-taken" };
        return this.#changePhoneSizes(() => this.#designs.savePhoneSize(size));
      }
      case "phone-size.remove":
        return this.#changePhoneSizes(() => this.#designs.removePhoneSize(command.sizeId));
    }
  }

  #changePhoneSizes(change: () => void) {
    return this.#options.accept(() => {
      change();
      return [{ type: "phone-sizes.changed", sizes: this.#designs.phoneSizes() }];
    });
  }

  readonly #previews = new Map<string, { htmlLength: number; images?: ReturnType<typeof studioImages> }>();

  /** The page as it is, or as it was at the last review. Only an open interactive frame may request images. Lists use design.get. */
  preview(revisionId: string, digest: string, path: string) {
    const revision = this.#designs.find(revisionId);
    if (!revision?.studio) return null;
    const isCurrent = revision.studio.digest === digest;
    if (!isCurrent && this.#designs.reviewed(revisionId)?.digest !== digest) return null;
    const key = `${revisionId}/${digest}`;
    if (path === revision.studio.path + "/index.html") {
      const html = isCurrent ? this.#designs.html(revisionId)! : this.#designs.reviewedHtml(revisionId);
      if (html === undefined) return null;
      // The newest one last. The map has several pages open at once.
      this.#previews.delete(key);
      this.#previews.set(key, { htmlLength: html.length });
      if (this.#previews.size > maxPreviews) this.#previews.delete(this.#previews.keys().next().value!);
      return html;
    }
    const current = this.#previews.get(key);
    if (!current) return null;
    if (!current.images) {
      const { store, projectsFolder } = this.#options;
      const discussion = store.findDiscussion(revision.discussionId);
      if (!discussion || !projectsFolder) return null;
      const parts = brainstormPath(projectsFolder, discussion.homeProjectId, discussion.id);
      if (!parts) return null;
      const workspace = join(realpathSync(dirname(projectsFolder)), ...parts);
      if (realpathSync(workspace) !== workspace) return null;
      current.images = studioImages(workspace, current.htmlLength);
    }
    return current.images(path);
  }

  /** Reads the current contents, including edits made after approval. */
  find(revisionId: string): DesignDocument | undefined {
    const revision = this.#designs.find(revisionId);
    if (!revision) return undefined;
    return { ...revision, label: this.#label(revision), html: this.#designs.html(revisionId)!, isApproved: this.#designs.isApproved(revisionId) };
  }

  /** Whether a brief of this discussion may name it. It has to be of the same discussion and approved at some time, because a later approval does not take a design out of a brief. */
  mayJoin(discussionId: string, { id, label, revision: revisionId }: ArtifactReference) {
    const revision = revisionId === null ? undefined : this.#designs.find(revisionId);
    return revision !== undefined && revision.discussionId === discussionId && revision.directionId === id && this.#label(revision) === label && this.#designs.wasApproved(revision.id);
  }

  /** Whether a message to this discussion may settle the part. A thread shows the mockups of its main discussion. */
  canCommit(discussionId: string, { revisionId, part }: TweakCommit) {
    const revision = this.#designs.find(revisionId);
    const mainId = this.#options.store.findDiscussion(discussionId)?.focus?.mainId;
    return (revision?.discussionId === discussionId || (mainId !== undefined && revision?.discussionId === mainId)) && revision!.tweaks?.some(({ id }) => id === part) === true && !this.#designs.isCommitted(revisionId, part);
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
    if (place.type !== "separate" && this.#designs.find(place.baseId)?.discussionId !== discussionId) return { status: "rejected", reason: "unknown-base" };
    return this.#save({ id: revisionId, discussionId, title, source, html, place });
  }

  #save({ html, place, ...added }: Pick<DesignRevision, "id" | "discussionId" | "title" | "source"> & { html: string; place: DesignPlace }): { status: "accepted"; revisionId: string } {
    const base = place.type === "separate" ? undefined : this.#designs.find(place.baseId)!;
    this.#options.accept(() => {
      const direction: DesignDirection | null = place.type === "iterate" ? null : { id: `direction-${added.id}`, discussionId: added.discussionId, position: this.#designs.nextPosition(added.discussionId) };
      if (direction) this.#designs.addDirection(direction);
      const directionId = direction?.id ?? base!.directionId;
      const revision: DesignRevision = { ...added, directionId, number: this.#designs.lastNumber(directionId) + 1, parentId: base?.id ?? null, createdAt: new Date().toISOString() };
      this.#designs.add(revision, html);
      // The person put it there.
      this.#designs.review(revision);
      return [{ type: "design.added", revision, direction, reviewed: this.#designs.reviewed(revision.id)! }];
    });
    return { status: "accepted", revisionId: added.id };
  }

  /** Only the note and its thread change later, never what it is about. That still works after the page has left the workspace. */
  #saveComment(comment: NewDesignComment): DesignsResults["design-comment.save"] {
    const { store } = this.#options;
    const { designComments } = store;
    // All threads of a discussion share its Studio.
    const mainOf = (id: string) => store.findDiscussion(id)?.focus?.mainId ?? id;
    const existing = designComments.find(comment.id);
    // A sent message has the note as it was, so a later change would only pretend to change it.
    if (existing?.isSent) return { status: "rejected", reason: "already-sent" };
    if (existing) {
      const original = existing.comment;
      const sameSource = mainOf(original.discussionId) === mainOf(comment.discussionId) && original.revisionId === comment.revisionId && original.digest === comment.digest;
      // A retry can arrive after the edit has already been saved.
      const sameTarget = isDeepStrictEqual(original.target, comment.target) || isDeepStrictEqual(original.target, comment.previousTarget);
      if (!sameSource || !sameTarget) return { status: "rejected", reason: "unknown-source" };
    }
    const revision = this.#designs.find(comment.revisionId);
    if (!existing && revision?.discussionId !== mainOf(comment.discussionId)) return { status: "rejected", reason: "unknown-revision" };
    const receiver = store.findDiscussion(comment.discussionId);
    // The thread can have finished since the window looked. Nobody could send the comment from there.
    if (receiver?.focus && receiver.closedAt !== null) return { status: "rejected", reason: "discussion-closed" };
    const { previousTarget: _previous, ...current } = comment;
    const saved: DesignComment = existing ? { ...existing.comment, target: comment.target, discussionId: comment.discussionId, text: comment.text } : { ...current, label: this.#label(revision!), title: revision!.title.replace(/\s+/g, " "), path: revision!.studio?.path ?? null };
    // Whoever comments on a page has seen it. A comment beside the pages is about none of them.
    const isSeen = !existing && !("spot" in saved.target) && (revision!.studio?.digest ?? null) === saved.digest && this.#isNew(revision!);
    return this.#options.accept(() => {
      designComments.save(saved);
      if (isSeen) this.#designs.review(revision!);
      return [{ type: "design-comment.changed", comment: saved }, ...(isSeen ? [this.#synced(revision!.discussionId)] : [])];
    });
  }

  #isNew({ id, studio }: DesignRevision) {
    const seen = this.#designs.reviewed(id);
    return seen === undefined || seen.digest !== (studio?.digest ?? null);
  }

  #organize({ revisionId, operation, target }: Extract<DesignsCommand, { type: "design.organize" }>): DesignsResults["design.organize"] {
    const store = this.#designs;
    const revision = store.find(revisionId);
    const rejected = { status: "rejected", reason: "unknown-revision" } as const;
    if (!revision) return rejected;
    const { screens, flows, active } = designFlows(store.of(revision.discussionId), revision.discussionId);
    const screen = screens.find(s => s.options.some(r => r.id === revisionId))!;
    const save = (work: () => void) => this.#options.accept(() => {
      work();
      return [this.#synced(revision.discussionId)];
    });
    if (operation === "remove") {
      const approval = active.find(a => a.revisionId === revisionId);
      return approval ? save(() => store.endApproval(approval.id, "removed")) : rejected;
    }
    if (operation === "try") return save(() => {
      store.organize(screen.root.directionId, "trial", revisionId);
      this.#bringBack(revision);
    });
    if (operation === "group") {
      const destination = screens.find(s => s.id === target);
      if (target !== revision.directionId && !destination) return rejected;
      if (destination && destination !== screen && destination.approved && screen.approved) return rejected;
      return save(() => {
        // Pin both sides. A later agent edit to parent paths must not undo the split.
        store.organize(screen.root.directionId, "screen", screen.id);
        store.organize(revision.directionId, "screen", target);
        if (!destination && !revision.flows) {
          const inherited = screen.steps.map(({ name, order }) => ({ name, order, action: "", change: "" }));
          store.organize(revision.directionId, "membership", JSON.stringify(inherited));
        }
      });
    }
    const steps = flows.find(f => f.name === target)?.steps;
    if (!steps || (operation !== "earlier" && operation !== "later")) return rejected;
    const index = steps.findIndex(s => s.id === screen.id);
    const next = index + (operation === "earlier" ? -1 : 1);
    if (index < 0 || !steps[next]) return rejected;
    // Keep the existing slots so an agent can still insert a page between two manual positions.
    const ranks = steps.map(s => s.rank);
    steps.splice(next, 0, ...steps.splice(index, 1));
    return save(() => {
      let previous = -Infinity;
      steps.forEach((s, i) => {
        const rank = Math.max(ranks[i]!, previous + 0.001);
        store.organize(s.root.directionId, "orders", JSON.stringify({ ...s.root.orders, [target]: rank }));
        store.organize(s.root.directionId, "membership", JSON.stringify(s.steps));
        previous = rank;
      });
    });
  }

  #setAside({ revisionId, isSetAside }: Extract<DesignsCommand, { type: "design.set-aside" }>): DesignsResults["design.set-aside"] {
    const store = this.#designs;
    const revision = store.find(revisionId);
    if (!revision) return { status: "rejected", reason: "unknown-revision" };
    // Handoff would still take it along.
    if (isSetAside && store.isApproved(revisionId)) return { status: "rejected", reason: "approved" };
    return this.#options.accept(() => {
      store.setAsideByPerson(revisionId, isSetAside, this.#sharing(revision.discussionId));
      return [this.#synced(revision.discussionId)];
    });
  }

  /** Whoever puts it into the flow or approves it has it in mind again. */
  #bringBack({ id, discussionId, isSetAside }: DesignRevision) {
    if (isSetAside) this.#designs.setAsideByPerson(id, false, this.#sharing(discussionId));
  }

  /** The discussion and its threads, which have one Studio. */
  #sharing(discussionId: string) {
    return [discussionId, ...this.#options.store.focused(discussionId).map(({ id }) => id)];
  }

  #variants(discussionId: string): Variant[] {
    const { directions, revisions } = this.#designs.of(discussionId);
    const letters = new Map(directions.map(({ id, position }) => [id, directionLetter(position)]));
    return revisions.map(({ id, directionId, number, title, studio, about, isSetAside = false }) => {
      const letter = letters.get(directionId)!;
      return { id, letter, label: `${letter}${number}`, title, path: studio?.path ?? null, isSetAside, isApproved: this.#designs.isApproved(id), isContext: about?.role === "context", choice: this.#designs.personChoice(id) };
    });
  }

  #synced(discussionId: string): WorkspaceChange {
    return { type: "design.synced", discussionId, designs: this.#designs.of(discussionId) };
  }

  /** What an agent has to know about the variants before it answers. Undefined while there is nothing to choose from. */
  variantNote(mainId: string) {
    return variantNote(this.#variants(mainId));
  }

  /** For one connection. `discussionId` is where its agent works, which can be a thread of `mainId`. */
  tool(mainId: string, discussionId: string, isActive: () => boolean): AgentTool {
    return mockupTool((input) => {
      if (!isActive()) return { text: "This turn is over. Nothing was changed.", isError: true };
      const variants = this.#variants(mainId);
      const { changes, problems } = readChange(input, variants, (choice) => this.#designs.messagesSince(discussionId, choice).map(withoutSelectedDesign));
      if (changes.length > 0) {
        this.#options.accept(() => {
          for (const { id, isSetAside } of changes) this.#designs.setAsideByAgent(id, isSetAside);
          return [this.#synced(mainId)];
        });
      }
      const now = this.#variants(mainId);
      const labels = (isSetAside: boolean) => now.filter((variant) => variant.isSetAside === isSetAside).map(({ label }) => label).join(", ") || "none";
      return { text: [...problems, `Set aside now: ${labels(true)}. In consideration: ${labels(false)}.`].join(" "), isError: problems.length > 0 };
    });
  }

  #approve({ approvalId, revisionId }: Extract<DesignsCommand, { type: "design.approve" }>): DesignsResults["design.approve"] {
    const revision = this.#designs.find(revisionId);
    if (!revision) return { status: "rejected", reason: "unknown-revision" };
    const existing = this.#designs.findApproval(approvalId);
    if (existing) return existing.revisionId === revisionId ? { status: "accepted" } : { status: "rejected", reason: "id-conflict" };
    const { discussionId } = revision;
    // Approving what is approved already would only repeat a line in the discussion.
    const { screens, active, approvedIds, isContext } = designFlows(this.#designs.of(discussionId), discussionId);
    if (approvedIds.has(revisionId)) return { status: "accepted" };
    if (isContext(revision)) return { status: "rejected", reason: "context" };
    return this.#options.accept(() => {
      const approval = { id: approvalId, discussionId, revisionId, afterRunId: this.#designs.lastRunId(discussionId), createdAt: new Date().toISOString() };
      const screen = screens.find(s => s.options.some(r => r.id === revisionId))!;
      for (const previous of active) {
        if (screen.options.some(r => r.id === previous.revisionId)) this.#designs.endApproval(previous.id, "replaced");
      }
      if (screen.root.trial) this.#designs.organize(screen.root.directionId, "trial", revisionId);
      this.#designs.approve(approval);
      this.#designs.review(revision);
      this.#bringBack(revision);
      return [this.#synced(discussionId)];
    });
  }
}
