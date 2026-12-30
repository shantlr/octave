import type { AgentCatalog, AgentDefault } from "@octave/contracts";
import { AgentLogo } from "./agent-logo.tsx";
import { choiceNote, isClaudeDefault, modelName } from "./model-options.ts";
import "./model-label.css";

/** Decorative, because the text or the tooltip beside it names the agent. Nothing for an agent without artwork. */
export const ModelLogo = ({ agent }: { agent: AgentDefault }) => agent && <AgentLogo id={agent.backendId} name="" size={15} />;

interface ModelLabelProps {
  catalog: AgentCatalog;
  agent: AgentDefault;
  /** Stands there while no model applies. */
  none?: string | undefined;
  /** Another badge stands beside the name, so Claude's own steps aside. */
  hasBadge?: boolean;
  /** Says why the choice cannot be used now. Only where nothing else on screen says it. */
  showsNote?: boolean;
}

/**
 * The model on a closed picker.
 * Claude calls one of its models "Default (recommended)", which says little here and takes much room. The lists keep that name.
 */
export function ModelLabel({ catalog, agent, none = "Choose model", hasBadge = false, showsNote = false }: ModelLabelProps) {
  if (!agent) return none;
  const note = showsNote && choiceNote(catalog, agent);
  return (
    <>
      {isClaudeDefault(catalog, agent) ? <>Claude{!hasBadge && <em className="default-badge">Default</em>}</> : modelName(catalog, agent)}
      {note && ` (${note})`}
    </>
  );
}
