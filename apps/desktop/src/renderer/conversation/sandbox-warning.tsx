import { Icon } from "../controls.tsx";

/** Stands in every place where a person can allow such a command. */
export function SandboxWarning() {
  return (
    <div className="sandbox-warning">
      <Icon name="warning" />
      <span><b>Runs outside the sandbox</b> and can change your repositories.</span>
    </div>
  );
}
