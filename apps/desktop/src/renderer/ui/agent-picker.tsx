import { useId, useState, type ComponentProps, type ReactNode } from "react";
import type { AgentDefault } from "@octave/contracts";
import { ModelLogo } from "../model-label.tsx";
import { AgentFields, AgentLabel } from "../agent-choice.tsx";
import { Icon } from "../controls.tsx";
import { Popover } from "./popover.tsx";

type Props = ComponentProps<typeof AgentFields> & {
  label: string;
  agent: AgentDefault;
  disabled: boolean;
  missing?: boolean;
  children: ReactNode;
};

export function AgentPicker({ label, agent, disabled, missing, children, ...fields }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={missing ? "quiet agent missing" : "quiet agent"} aria-label={label} popoverTarget={id} disabled={disabled}>
      <ModelLogo agent={agent} />
      <span>{agent ? <AgentLabel catalog={fields.catalog} agent={agent} /> : "Choose an agent"}</span>
      <Icon name="down" />
    </button>
    <Popover id={id} className="popover agent-popover" onToggle={event => {
      if (event.target === event.currentTarget) setOpen(event.newState === "open");
    }}>
      {/* Mounting the fields refreshes the catalog. */}
      {open && <><AgentFields {...fields} />{children}</>}
    </Popover>
  </>;
}
