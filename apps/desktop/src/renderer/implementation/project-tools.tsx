import { canSetUp, maxSetupLength, nameOfTool, type Implementation, type ProjectTools as Tools } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button.tsx";
import { Form } from "../ui/form.tsx";

const named = ({ name, version }: { name: string; version: string }) => `${nameOfTool(name)} ${version}`.trim();

/** Undefined when the project names its own. */
function machineNode({ tools, machineNode }: Tools) {
  if (tools.some(({ name }) => name === "node")) return undefined;
  return machineNode === null ? "no Node on the machine" : `Node ${machineNode} of the machine`;
}

/** In one line, without where it comes from. */
export function describeTools(tools: Tools) {
  return [...tools.tools.toReversed().map(named), machineNode(tools)].filter(Boolean).join(" · ");
}

/** Which versions the setup command and the agent get, and who says so. */
export function ProjectTools({ tools }: { tools: Tools }) {
  const parts = [
    ...tools.tools.map((tool) => `${named(tool)} from ${tool.source}`),
    ...tools.skipped.map((tool) => `without ${tool.name ? named(tool) : "the versions of the repository"}`),
    tools.tools.length + tools.skipped.length === 0 && "The repository names no version",
    machineNode(tools),
  ].filter(Boolean);
  return <p className="facts used-tools" aria-label="Tools of the project">{parts.join(" · ")}</p>;
}

/** Runs another setup command, or the same one again, in the checkout as it is. */
export function SetUpAgain({ implementation, disabled, isWorking }: { implementation: Implementation; disabled: boolean; isWorking: boolean }) {
  const { id, setupCommand, repositoryId } = implementation;
  const [command, setCommand] = useState<string>();
  const [problem, setProblem] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const isOpen = command !== undefined;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !isOpen) opener.current?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);
  if (!canSetUp(implementation)) return null;

  const open = async () => {
    setProblem("");
    setCommand(setupCommand ?? "");
    if (setupCommand !== null) return;
    const suggestions = await window.octave.implementations.suggestions(repositoryId).catch(() => []);
    const install = suggestions.find(({ script, isGuess }) => script === null && !isGuess);
    // Only while nothing was typed.
    if (install) setCommand((current) => (current === "" ? install.command : current));
  };
  const run = async () => {
    if (!command?.trim() || disabled || isWorking) return;
    const result = await window.octave.implementations.setUp(id, command.trim()).catch(() => undefined);
    if (result?.status === "accepted") return setCommand(undefined);
    setProblem(result?.reason === "run-active" ? "An agent still works here. Run it when the agent is done." : result ? "This is not possible at the moment." : "That did not reach Octave. Try again.");
  };
  if (!isOpen) {
    return (
      <div className="set-up-again">
        <Button ref={opener} type="button" className="quiet" disabled={disabled} onClick={open}>
          {setupCommand === null ? "Add a setup command…" : "Change the setup command…"}
        </Button>
      </div>
    );
  }
  return (
    <div className="set-up-again">
      <Form
        onSubmit={run}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setCommand(undefined);
        }}
      >
        <label htmlFor={`setup-of-${id}`}>Setup command</label>
        <input id={`setup-of-${id}`} autoFocus autoComplete="off" spellCheck={false} maxLength={maxSetupLength} placeholder="pnpm install" value={command} onChange={({ target }) => setCommand(target.value)} />
        <Button type="submit" className="outline" disabled={disabled || isWorking || !command.trim()}>
          Run setup
        </Button>
        <button type="button" className="quiet" onClick={() => setCommand(undefined)}>
          Cancel
        </button>
        <p>{isWorking ? "An agent works here. You can run this when it is done." : "Installs the tools of the project first, then runs in this checkout, outside the sandbox of the agent. Changes in the checkout stay."}</p>
        {problem && <p role="alert">{problem}</p>}
      </Form>
    </div>
  );
}
