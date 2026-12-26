import type { ProjectRepository } from "@octave/contracts";
import { useState } from "react";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "./review-text.ts";

export type RepositoryChoice = Pick<ProjectRepository, "path" | "name">;

/** The local checkouts of a project. Nothing is saved here. The form around it does that. */
export function RepositoriesField({ repositories, onChange }: { repositories: RepositoryChoice[]; onChange: (repositories: RepositoryChoice[]) => void }) {
  const [problem, setProblem] = useState("");
  const [isChoosing, setIsChoosing] = useState(false);
  const add = async () => {
    setProblem("");
    setIsChoosing(true);
    const result = await window.octave.review.chooseRepository().catch(() => ({ status: "rejected", reason: "failed" }) as const);
    setIsChoosing(false);
    if (result.status === "rejected") setProblem(repositoryProblems[result.reason]);
    else if (result.status === "found" && repositories.some(({ path }) => path === result.path)) setProblem("This repository is in the list already.");
    else if (result.status === "found") onChange([...repositories, { path: result.path, name: result.name }]);
  };

  return (
    <section className="repositories" aria-label="Repositories">
      <span className="field-label">
        Repositories <small>optional</small>
      </span>
      <p>For reviews and implementations. Your checkout is only read. Agents work in a checkout of their own.</p>
      {repositories.length > 0 && (
        <ul>
          {repositories.map(({ path, name }) => (
            <li key={path}>
              <span title={path}>
                {name}
                <small>{path}</small>
              </span>
              <button type="button" className="quiet" aria-label={`Remove repository ${name}`} title="Remove from this project. The folder stays as it is." onClick={() => onChange(repositories.filter((other) => other.path !== path))}>
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {problem && <p role="alert">{problem}</p>}
      <button type="button" className="outline" disabled={isChoosing} onClick={() => void add()}>
        <Icon name="plus" /> Add repository…
      </button>
    </section>
  );
}
