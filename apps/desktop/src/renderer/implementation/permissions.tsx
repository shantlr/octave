import type { Project } from "@octave/contracts";
import { useState } from "react";
import { Select } from "../select.tsx";

interface PermissionsProps {
  project: Project;
  disabled: boolean;
  active?: boolean | undefined;
  draft?: boolean | undefined;
  onDraft?: (auto: boolean) => void;
}

export function Permissions({ project, disabled, active, draft, onDraft }: PermissionsProps) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function change(value: string) {
    if (onDraft) return onDraft(value === "auto");
    setSaving(true);
    const result = await window.octave.setProjectPermissions(project.id, value === "auto").catch(() => undefined);
    setFailed(result?.status !== "accepted");
    setSaving(false);
  }

  return (
    <div className="implementation-permissions" title={active !== undefined ? "Permissions for this run" : `Permissions for new implementation runs in ${project.name}`}>
      <Select
        label="Permissions"
        showDescriptions
        value={(active ?? draft ?? project.autoPermissions) ? "auto" : "ask"}
        disabled={active !== undefined || disabled || saving}
        options={[
          { value: "ask", label: "Ask", description: "You review permission requests for this project." },
          { value: "auto", label: "Auto", description: "The agent can approve actions without asking you. Applies to new runs across this project." },
        ]}
        onChange={(value) => void change(value)}
      />
      {failed && <small role="alert">Couldn’t save permissions. Try again.</small>}
    </div>
  );
}
