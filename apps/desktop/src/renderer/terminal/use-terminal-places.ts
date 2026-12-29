import type { Discussion } from "@octave/contracts";
import type { TerminalPlace } from "@octave/contracts/terminal";
import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "../workspace.ts";
import { useTerminalStore, type TerminalRepository } from "./store.ts";

/** The repositories that a discussion has a terminal for, and the chosen one. An implementation has exactly one. */
export function useTerminalPlaces(discussion: Discussion): { repositories: TerminalRepository[]; repository: TerminalRepository | undefined; place: TerminalPlace | undefined } {
  const own = useWorkspaceStore(
    useShallow(({ workspace }) => {
      const implementation = workspace?.implementations.find(({ discussionId }) => discussionId === discussion.id);
      if (implementation) return [implementation.repositoryId];
      return (workspace?.repositories ?? []).filter(({ projectId }) => projectId === discussion.homeProjectId).map(({ id }) => id);
    }),
  );
  const names = useWorkspaceStore(
    useShallow(({ workspace }) => own.map((id) => workspace?.implementations.find(({ repositoryId }) => repositoryId === id)?.repositoryName ?? workspace?.repositories.find((repository) => repository.id === id)?.name ?? "")),
  );
  const paths = useWorkspaceStore(useShallow(({ workspace }) => own.map((id) => workspace?.repositories.find((repository) => repository.id === id)?.path ?? "")));
  // One that left the project can still have programs, and there has to be a way to them.
  const left = useTerminalStore(useShallow(({ spaces }) => (spaces ?? []).filter(({ discussionId, repositoryId }) => discussionId === discussion.id && !own.includes(repositoryId)).flatMap(({ repositoryId, repositoryName }) => [repositoryId, repositoryName])));
  const chosen = useTerminalStore(({ repositories }) => repositories[discussion.id]);

  const repositories: TerminalRepository[] = own.map((id, index) => ({ id, name: names[index]!, ...(paths[index] && { path: paths[index] }) }));
  for (let index = 0; index < left.length; index += 2) repositories.push({ id: left[index]!, name: left[index + 1]! });
  const repository = repositories.find(({ id }) => id === chosen) ?? repositories[0];
  return { repositories, repository, place: repository && { discussionId: discussion.id, repositoryId: repository.id } };
}
