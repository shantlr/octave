import { defaultDelivery, type ProjectRepository } from "@octave/contracts";
import { useState } from "react";
import { DeliveryFields } from "../completion/delivery-fields.tsx";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "./review-text.ts";
import { Button } from "../ui/button.tsx";

export type RepositoryChoice = Pick<ProjectRepository, "path" | "name"> & Partial<Pick<ProjectRepository, "id" | "delivery">>;

/** The local checkouts of a new project. Nothing is saved here. The form around it does that. */
export function RepositoriesField({ repositories, onChange }: { repositories: RepositoryChoice[]; onChange: (repositories: RepositoryChoice[]) => void }) {
  const [problem, setProblem] = useState("");
  const [isChoosing, setIsChoosing] = useState(false);
  const add = async () => {
    setProblem("");
    setIsChoosing(true);
    // Without a path, the system dialog opens where the person last browsed.
    const result = await window.octave.review.chooseRepository("~/").catch(() => ({ status: "rejected", reason: "failed" }) as const);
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
      <p>Chat and handoff agents can read these repositories. Implementations use a separate checkout.</p>
      {repositories.length > 0 && (
        <ul>
          {repositories.map(({ path, name, id, delivery }) => (
            <li key={path}>
              <span title={path}>
                {name}
                <small>{path}</small>
              </span>
              <button type="button" className="quiet" aria-label={`Remove repository ${name}`} title="Remove from this project. The folder stays as it is." onClick={() => onChange(repositories.filter((other) => other.path !== path))}>
                <Icon name="close" small />
              </button>
              {id === undefined ? (
                <small className="delivery">Save first. Then you can choose here how finished work is merged.</small>
              ) : (
                <DeliveryFields repositoryId={id} name={name} delivery={delivery ?? defaultDelivery} onChange={(next) => onChange(repositories.map((other) => (other.path === path ? { ...other, delivery: next } : other)))} />
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && <p role="alert">{problem}</p>}
      <Button type="button" className="outline" isWorking={isChoosing} workingText={<><Icon name="plus" /> Add repository</>} onClick={add}>
        <Icon name="plus" /> Add repository…
      </Button>
    </section>
  );
}
