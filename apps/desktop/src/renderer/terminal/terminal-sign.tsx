import { useState } from "react";
import { useRunning } from "./store.ts";
import { TerminalIcon } from "./terminal-icon.tsx";
import "./terminal.css";

/** In the sidebar, for as long as something runs in the terminals of these discussions. */
export function TerminalSign({ discussionIds }: { discussionIds: readonly string[] }) {
  const running = useRunning(discussionIds);
  const [last, setLast] = useState("");
  if (running !== "" && running !== last) setLast(running);
  // Most sessions never run anything.
  if (last === "") return null;
  const tip = `Running in the terminal: ${last}`;
  return (
    <span className="terminal-sign terminal-live" role="img" aria-label={tip} title={tip} hidden={running === ""}>
      <TerminalIcon />
    </span>
  );
}
