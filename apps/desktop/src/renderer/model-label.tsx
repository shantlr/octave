import type { AgentCatalog, AgentDefault } from "@octave/contracts";
import { AgentLogo } from "./agent-logo.tsx";
import { isClaudeDefault, modelName } from "./model-options.ts";
import "./model-label.css";

/** Decorative, because the text or the tooltip beside it names the agent. Nothing for an agent without artwork. */
export const ModelLogo = ({ agent }: { agent: AgentDefault }) => agent && <AgentLogo id={agent.backendId} name="" size={15} />;

/** Claude calls one of its models "Default (recommended)", which says little on a closed picker and takes much room. The lists keep that name. */
export const ClaudeDefault = () => <>Claude<em className="default-badge">Default</em></>;

/** The model on a closed picker. */
export function ModelLabel({ catalog, agent }: { catalog: AgentCatalog; agent: AgentDefault }) {
  return isClaudeDefault(catalog, agent) ? <ClaudeDefault /> : (modelName(catalog, agent) ?? "Choose model");
}
