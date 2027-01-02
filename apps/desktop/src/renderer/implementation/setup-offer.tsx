import { useEffect, useState } from "react";
import { Checkbox } from "../controls.tsx";

/**
 * A checkout on a runner starts without dependencies, and its agent cannot download them. So a launch without a setup command offers
 * the one of the package manager that the repository names. `command` is `null` until the person takes it.
 */
export function useSetupOffer(repositoryId: string | undefined, isOffered: boolean, disabled: boolean) {
  const [found, setFound] = useState<{ repositoryId: string; command: string }>();
  const [takenFor, setTakenFor] = useState<string>();
  useEffect(() => {
    if (!repositoryId || !isOffered) return;
    let isStale = false;
    void window.octave.implementations.suggestions(repositoryId).catch(() => []).then((rows) => {
      const install = rows.find(({ script, isGuess }) => script === null && !isGuess);
      if (!isStale) setFound(install && { repositoryId, command: install.command });
    });
    return () => {
      isStale = true;
    };
  }, [repositoryId, isOffered]);
  const offer = isOffered && found?.repositoryId === repositoryId ? found?.command : undefined;
  const isTaken = offer !== undefined && takenFor === repositoryId;
  return {
    command: isTaken ? offer : null,
    field: offer !== undefined && (
      <label className="setup-offer">
        <Checkbox checked={isTaken} disabled={disabled} onChange={({ target }) => setTakenFor(target.checked ? repositoryId : undefined)} />
        <span>Run <code>{offer}</code> before the agent starts</span>
      </label>
    ),
  };
}

/** What someone wrote stays with its repository. `saved` applies until then. */
export function useSetupCommand(repositoryId: string | undefined, saved: string | null | undefined) {
  const [edits, setEdits] = useState(() => new Map<string, string>());
  const [opened, setOpened] = useState<string>();
  const draft = repositoryId === undefined ? undefined : edits.get(repositoryId);
  const value = draft ?? saved ?? "";
  const autoFocus = repositoryId !== undefined && opened === repositoryId;
  return {
    value,
    autoFocus,
    changed: edits.size > 0,
    visible: autoFocus || draft !== undefined || value !== "",
    open: () => setOpened(repositoryId),
    edit(command: string) {
      if (repositoryId !== undefined) setEdits((current) => new Map(current).set(repositoryId, command));
    },
  };
}
