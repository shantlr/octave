import { useId, type ReactNode } from "react";
import "./repository-choice.css";

interface Option {
  id: string;
  name: string;
  /** For the tooltip, such as the folder. */
  title?: string | undefined;
  /** After the name. */
  mark?: ReactNode;
}

/** One of a few, side by side. */
export function RepositoryChoice({ label, options, chosen, onChoose }: { label: string; options: readonly Option[]; chosen: string; onChoose: (id: string) => void }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="repository-choice">
      {options.map(({ id, name: text, title, mark }) => (
        <label key={id} title={title}>
          <input type="radio" name={name} checked={id === chosen} onChange={() => onChoose(id)} />
          <span>
            {text}
            {mark}
          </span>
        </label>
      ))}
    </div>
  );
}
