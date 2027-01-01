import { Opal } from "./ui/opal.tsx";
import type { WorkspaceData } from "./workspace-state.ts";
import { configurableAgents, type AgentBackend, type AgentCatalog, type AgentDefault } from "@octave/contracts";
import { useEffect, useState } from "react";
import { RunnerDefaults } from "./runner-choice.tsx";
import { AgentLogo, hasLogo } from "./agent-logo.tsx";
import { Icon } from "./controls.tsx";
import { ModelFields } from "./model-choice.tsx";
import { Switch } from "./ui/switch.tsx";
import { Button } from "./ui/button.tsx";
import "./agent-settings.css";

type Ready = Record<string, boolean>;
/** The result of a check is worked out while drawing, because the new catalog can arrive before or after the answer to the check. */
type Status = { type: "checked"; before: Ready } | { type: "said"; text: string };

const isReady = ({ availability }: AgentBackend) => availability.status === "available";
const readyIn = (catalog: AgentCatalog): Ready => Object.fromEntries(configurableAgents(catalog).map((agent) => [agent.id, isReady(agent)]));

function describeState({ name, availability, isOff }: AgentBackend) {
  if (availability.status === "available") return isOff ? "Off · Hidden outside Settings" : "Ready";
  if (availability.status !== "unavailable") return "";
  switch (availability.reason) {
    case "not-installed":
      return `Install ${name} on this Mac, then click Check again.`;
    case "signed-out":
    case "billing-unclear":
      return `Sign in to ${name} with your subscription, then click Check again.`;
    case "start-failed":
    case "start-timeout":
      return `${name} did not start. Click Check again to retry.`;
  }
}

function describeCheck(agents: AgentBackend[], before: Ready) {
  const changed = agents.filter((agent) => isReady(agent) !== (before[agent.id] ?? false));
  return ["Checked just now.", ...(changed.length === 0 ? ["No changes found."] : changed.map((agent) => `${agent.name} is ${isReady(agent) ? "ready to use" : "no longer ready"}.`))].join(" ");
}

/** Shows what is on this Mac, and is the only place that still offers an agent after it was turned off. */
export function AgentSettingsPage({ workspace, disabled, onDefaultAgent }: { workspace: WorkspaceData; disabled: boolean; onDefaultAgent: (agent: AgentDefault) => void }) {
  const { catalog, defaultAgent } = workspace;
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<Status>();
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);
  // Codex first, as in the sidebar.
  const agents = configurableAgents(catalog).toSorted((a, b) => Number(b.id === "codex") - Number(a.id === "codex"));

  /** Can take many seconds. The switches keep working meanwhile. */
  const check = async () => {
    const before = readyIn(catalog);
    setChecking(true);
    setStatus(undefined);
    try {
      await window.octave.refreshCatalog(true);
      setStatus({ type: "checked", before });
    } catch {
      setStatus({ type: "said", text: "The agents could not be checked. Try again." });
    } finally {
      setChecking(false);
    }
  };
  /** Says which state it wants, so a second click before the answer changes nothing. */
  const toggle = async ({ id, name, isOff }: AgentBackend) => {
    const wasDefault = defaultAgent?.backendId === id;
    const result = await window.octave.setAgentEnabled(id, isOff === true).catch(() => undefined);
    const done = isOff ? `${name} is ready to use.` : `${wasDefault ? "Default changed to Ask each time. " : ""}Existing discussions keep their agent.`;
    setStatus({ type: "said", text: result?.status === "accepted" ? done : "That change was not saved. Try again." });
  };

  const choose = (agent: AgentDefault) => {
    setStatus(undefined);
    onDefaultAgent(agent);
  };

  const isNoneEnabled = agents.every((agent) => agent.isOff || !isReady(agent)) && !agents.some(({ availability }) => availability.status === "unchecked" || availability.status === "checking");
  const text = () => {
    if (status?.type === "checked") return describeCheck(agents, status.before);
    return status?.text ?? (isNoneEnabled ? "No agent is enabled. You can still read past discussions." : "");
  };

  return (
    <div className="agent-settings">
      <h2>Agents</h2>
      <p>Octave checks this Mac for agents. Turning an agent off hides it from menus, the sidebar and subscription trackers.</p>
      <section aria-labelledby="agents-on-this-mac">
        <header>
          <h3 id="agents-on-this-mac">On this Mac</h3>
          <Button type="button" className="outline" disabled={disabled} onClick={check}>
            Check again
          </Button>
        </header>
        <ul>
          {agents.map((agent) => (
            <li key={agent.id} className="opal-row">
              <Opal waiting={checking || agent.availability.status === "checking" || agent.availability.status === "unchecked"} label={`Checking ${agent.name}`} />
              <span className="mark" data-agent={agent.id} aria-hidden>
                {hasLogo(agent.id) ? <AgentLogo id={agent.id} name="" size={20} /> : <Icon name="agents" />}
              </span>
              <div>
                <b>{agent.name}</b>
                <small>{!checking && describeState(agent)}</small>
              </div>
              {isReady(agent) && <Switch label={`Use ${agent.name}`} isOn={!agent.isOff} disabled={disabled} onToggle={() => void toggle(agent)} />}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <ModelFields
          label="Default model"
          hint="For projects without their own default."
          none="Ask each time"
          catalog={catalog}
          pins={workspace.pinnedModels}
          others={[{ name: "Ask each time", agent: null, isChosen: defaultAgent === null, onChoose: () => choose(null) }]}
          value={defaultAgent}
          onChange={choose}
        >
          <RunnerDefaults workspace={workspace} disabled={disabled} />
        </ModelFields>
      </section>
      <p role="status">{text()}</p>
    </div>
  );
}
