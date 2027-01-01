import type { MemoryCommand, MemoryResults, ProjectKnowledge, ProjectKnowledgeResult, ProjectRecord, WorkspaceChange } from "@octave/contracts";
import type { Store } from "../store.ts";
import { groupOf } from "./groups.ts";
import { nameOf } from "./recall/terms.ts";

type ProjectCommand = Extract<MemoryCommand, { type: "memory.project" | "memory.project-source" | "memory.project-edit" | "memory.add-rule" }>;

interface Host {
  store: Store;
  change: (work: () => WorkspaceChange[]) => void;
}

/** The page of a project, where the person reads and sorts what agents get. */
export class ProjectKnowledgePage {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  handle<Type extends ProjectCommand["type"]>(command: Extract<ProjectCommand, { type: Type }>): MemoryResults[Type];
  handle(command: ProjectCommand): MemoryResults[ProjectCommand["type"]] {
    const { memory } = this.#host.store;
    switch (command.type) {
      case "memory.project":
        return this.#read(command.projectId, command.topic, command.query);
      case "memory.project-source": {
        const source = memory.projectSource(command.projectId, command.ref);
        return source ? { status: "loaded", excerpt: source.excerpt } : { status: "rejected", reason: "hidden" };
      }
      case "memory.project-edit":
        return this.#change(() => memory.editInProject(command.projectId, command.ref, command.edit));
      case "memory.add-rule":
        return this.#change(() => {
          const ref = this.#host.store.projects().some(({ id }) => id === command.projectId) ? memory.addRule(command.projectId, command.text) : "denied";
          return ref === "denied" ? ref : { undo: { ref, edit: { action: "undo" } } };
        });
    }
  }

  #change(work: () => Pick<Extract<ProjectKnowledgeResult, { status: "accepted" }>, "undo"> | "stale" | "denied"): ProjectKnowledgeResult {
    const outcome: { result: ReturnType<typeof work> } = { result: "denied" };
    this.#host.change(() => {
      outcome.result = work();
      // The storage reports the change itself.
      return [];
    });
    return typeof outcome.result === "string" ? { status: "rejected", reason: outcome.result } : { status: "accepted", undo: outcome.result.undo };
  }

  #read(projectId: string, wanted: string | null, query: string): ProjectKnowledge {
    const { memory, lifecycle } = this.#host.store;
    const states = lifecycle.progress();
    const roots = memory.roots();
    const words = query.trim().toLowerCase();
    const all = memory.project(projectId).map((item) => {
      const root = item.origin === undefined ? undefined : roots.get(item.origin);
      return { item, group: item.state === "superseded" ? ("replaced" as const) : groupOf(item, (id) => states.get(id)), from: root?.projectId === projectId ? root.title : null };
    });
    const shown = all.filter(({ item, from }) => words === "" || `${item.text} ${item.topic} ${from ?? ""}`.toLowerCase().includes(words));
    const rules = shown.filter(({ group }) => group === "rule");
    const topics = [...Map.groupBy(shown.filter(({ group }) => group !== "rule"), ({ item }) => nameOf(item.topic))]
      .map(([key, entries]) => ({ key, name: entries[0]!.item.topic, entries }))
      .toSorted((one, other) => one.name.localeCompare(other.name, "en"));
    const chosen = wanted === null ? undefined : topics.find(({ key }) => key === nameOf(wanted));
    const topic = chosen ?? (words !== "" && rules.length === 0 ? topics[0] : undefined);
    const records = topic ? topic.entries : rules;
    return {
      ruleCount: rules.length,
      topics: topics.map(({ name, entries }) => ({ name, count: entries.length, isCurrent: entries.some(({ group }) => group === "work") })),
      topic: topic?.name ?? null,
      records: records
        .map(({ item, group, from }): ProjectRecord => ({
          id: item.id,
          revision: item.revision,
          group,
          topic: item.topic,
          text: item.text,
          isProblem: item.kind === "problem",
          from,
          at: item.reportedAt ?? null,
          isAutomatic: group === "rule" && item.cause === "captured" && item.place === undefined,
          isMoved: item.place !== undefined && group === item.place,
          isEverywhere: item.scope.kind === "personal",
          hasSource: memory.projectSource(projectId, item) !== null,
          replacement: item.replacement,
        }))
        .toSorted((one, other) => (topic ? 0 : (one.at ?? 0) - (other.at ?? 0))),
    };
  }
}
