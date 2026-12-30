import { useId, type CSSProperties, type ReactNode } from "react";
import "./repository-choice.css";

interface Option {
  id: string;
  name: string;
  /** For the tooltip, such as the folder. */
  title?: string | undefined;
  /** After the name. */
  mark?: ReactNode;
}

interface RepositoryChoiceProps {
  label: string;
  options: readonly Option[];
  chosen: string;
  onChoose: (id: string) => void;
  /** Fills its place with options of the same width, and the selection slides between them. */
  isEven?: boolean;
}

/** One of a few, side by side. */
export function RepositoryChoice({ label, options, chosen, onChoose, isEven = false }: RepositoryChoiceProps) {
  const name = useId();
  const position = { "--count": options.length, "--index": options.findIndex(({ id }) => id === chosen) } as CSSProperties;
  return (
    <div role="radiogroup" aria-label={label} className={isEven ? "repository-choice even" : "repository-choice"} style={isEven ? position : undefined}>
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
