import type { ProjectRepository } from "@octave/contracts";
import { useState } from "react";
import { DeliveryFields, noDelivery } from "../completion/delivery-fields.tsx";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "./review-text.ts";

export type RepositoryChoice = Pick<ProjectRepository, "path" | "name"> & Partial<Pick<ProjectRepository, "id" | "delivery">>;

/** The local checkouts of a project. Nothing is saved here. The form around it does that. */
export function RepositoriesField({ repositories, ownBranches, onChange }: { repositories: RepositoryChoice[]; ownBranches: ReadonlySet<string>; onChange: (repositories: RepositoryChoice[]) => void }) {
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
      <p>For reviews and implementations. Agents work in a checkout of their own. Yours only changes when you merge.</p>
      {repositories.length > 0 && (
        <ul>
          {repositories.map(({ path, name, id, delivery }) => (
            <li key={path}>
              <span title={path}>
                {name}
                <small>{path}</small>
              </span>
              <button type="button" className="quiet" aria-label={`Remove repository ${name}`} title="Remove from this project. The folder stays as it is." onClick={() => onChange(repositories.filter((other) => other.path !== path))}>
                <Icon name="close" />
              </button>
              {id === undefined ? (
                <small className="delivery">Save first. Then you can choose here how finished work is merged.</small>
              ) : (
                <DeliveryFields repositoryId={id} name={name} delivery={delivery ?? noDelivery} ownBranches={ownBranches} onChange={(next) => onChange(repositories.map((other) => (other.path === path ? { ...other, delivery: next } : other)))} />
              )}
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
