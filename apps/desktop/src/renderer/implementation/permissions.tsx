import type { Project, Run } from "@octave/contracts";
import { useState } from "react";
import { Select } from "../select.tsx";
import { Button } from "../ui/button.tsx";

interface PermissionsProps {
  project: Project;
  disabled: boolean;
  active?: Run | undefined;
  draft?: boolean | undefined;
  onDraft?: (auto: boolean) => void;
}

export function Permissions({ project, disabled, active, draft, onDraft }: PermissionsProps) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function change(value: string) {
    if (onDraft) return onDraft(value === "auto");
    setSaving(true);
    const result = await window.octave.setProjectPermissions(project.id, value === "auto", active?.id).catch(() => undefined);
    setFailed(result?.status !== "accepted");
    setSaving(false);
  }

  return (
    <div className="implementation-permissions" title={active !== undefined ? "Permissions for this run and new runs in this project" : `Permissions for new implementation runs in ${project.name}`}>
      <Select
        label="Permissions"
        showDescriptions
        value={(active?.autoPermissions ?? draft ?? project.autoPermissions) ? "auto" : "ask"}
        disabled={active?.permissionChange === "pending" || disabled || saving}
        options={[
          { value: "ask", label: "Standard", description: "Allow routine inspection. Review sensitive requests." },
          { value: "auto", label: "Auto", description: "The agent can approve actions without asking you. Also used for future runs across this project." },
        ]}
        onChange={(value) => void change(value)}
      />
      {active?.permissionChange === "next-run" && active.autoPermissions !== !!project.autoPermissions && (
        <small role="status">
          {project.autoPermissions ? "Auto" : "Standard"} applies next run.{" "}
          <Button type="button" className="quiet" disabled={disabled || saving} onClick={() => change(active.autoPermissions ? "auto" : "ask")}>Undo</Button>
        </small>
      )}
      {failed && <small role="alert">Couldn’t save permissions. Try again.</small>}
    </div>
  );
}
