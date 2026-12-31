import type { Project, RepositoryDelivery } from "@octave/contracts";
import { useRef, useState } from "react";
import type { RepositoryChoice } from "./review/repositories-field.tsx";
import { useWorkspaceStore } from "./workspace.ts";

type Change =
  | { kind: "project"; label: string; apply: (project: Project) => Project }
  | { kind: "repositories"; label: string; repositories: RepositoryChoice[] }
  | { kind: "delivery"; label: string; id: string; delivery: RepositoryDelivery };

interface Entry {
  change: Change;
  failed?: boolean;
}

async function write(id: string, change: Change) {
  switch (change.kind) {
    case "project": {
      // The command replaces all fields. Rebase only this edit on the last accepted
      // project so a failed field never rides along with another change or retry.
      const current = useWorkspaceStore.getState().workspace?.projects.find(project => project.id === id);
      return current && window.octave.updateProject(change.apply(current));
    }
    case "repositories":
      return window.octave.review.saveRepositories(id, change.repositories.map(repo => repo.path));
    case "delivery":
      return window.octave.completion.saveDelivery(change.id, change.delivery);
  }
}

/** What an accepted change replaces in the workspace. */
function replacedBy(id: string, { kind }: Change) {
  const { workspace } = useWorkspaceStore.getState();
  return kind === "project" ? workspace?.projects.find(project => project.id === id) : workspace?.repositories;
}

/** The answer to a change can overtake its event. Without the edit, the old value would come back until then. */
function untilArrived(id: string, change: Change, before: unknown) {
  if (replacedBy(id, change) !== before) return;
  return new Promise<void>(resolve => {
    const finish = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = useWorkspaceStore.subscribe(() => {
      if (replacedBy(id, change) !== before) finish();
    });
    // The core can go away in between. The edit was accepted, so nothing is lost.
    const timer = setTimeout(finish, 1000);
  });
}

// Owned by the workspace. Each project drains independently, even after navigation.
export function useProjectChanges() {
  const pending = useRef(new Map<string, Map<string, Entry>>());
  const tails = useRef(new Map<string, Promise<void>>());
  const [states, setStates] = useState<Record<string, { entries: Entry[]; saved: number }>>({});

  function submit(id: string, change: Change) {
    const edits = pending.current.get(id) ?? new Map<string, Entry>();
    pending.current.set(id, edits);
    const publish = () => {
      const state = { entries: [...edits.values()], saved: edits.size ? 0 : Date.now() };
      setStates(previous => ({ ...previous, [id]: state }));
    };
    const key = change.kind === "delivery" ? change.id : change.label;
    const entry: Entry = { change };
    edits.set(key, entry);
    publish();
    const next = (tails.current.get(id) ?? Promise.resolve()).then(async () => {
      if (edits.get(key) !== entry) return;
      const before = replacedBy(id, change);
      const result = await write(id, change).catch(() => undefined);
      if (result?.status === "accepted") await untilArrived(id, change, before);
      if (edits.get(key) !== entry) return;
      if (result?.status === "accepted") {
        edits.delete(key);
        if (change.kind === "repositories") {
          for (const [repoId, edit] of edits) {
            if (edit.change.kind === "delivery" && !change.repositories.some(repo => repo.id === repoId)) edits.delete(repoId);
          }
        }
      } else edits.set(key, { change, failed: true });
      publish();
    }).finally(() => {
      if (tails.current.get(id) === next) tails.current.delete(id);
      if (!edits.size) pending.current.delete(id);
    });
    tails.current.set(id, next);
  }

  return (original: Project, originalRepos: RepositoryChoice[]) => {
    const { id } = original;
    const { entries = [], saved = 0 } = states[id] ?? {};
    let project = original;
    let repositories = originalRepos;
    for (const { change } of entries) {
      if (change.kind === "project") project = change.apply(project);
      if (change.kind === "repositories") repositories = change.repositories;
    }
    for (const { change } of entries) {
      if (change.kind === "delivery") repositories = repositories.map(repo => repo.id === change.id ? { ...repo, delivery: change.delivery } : repo);
    }
    return {
      project, repositories, saved,
      failures: entries.filter(entry => entry.failed).map(entry => entry.change),
      save: (change: Change) => submit(id, change),
    };
  };
}
