import type { Discussion } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { ariaKeys, label, paneKeys } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { RunMenu } from "./run-menu.tsx";
import { useRunning, useTerminalStore } from "./store.ts";
import { TerminalIcon } from "./terminal-icon.tsx";
import { useTerminalPlaces } from "./use-terminal-places.ts";
import "./terminal.css";

/** For the header of a discussion or an implementation: shows the terminal, and starts a saved command in it. */
export function TerminalButton({ discussion, panes, editing }: { discussion: Discussion; panes: DiscussionPanes; editing: boolean }) {
  const { repositories, repository, place } = useTerminalPlaces(discussion);
  const running = useRunning([discussion.id]);
  const isOpen = panes.isOpen(discussion.id, "terminal");
  const toggle = () => {
    if (!isOpen) useTerminalStore.setState({ wantsFocus: true });
    panes.toggle(discussion.id, "terminal");
  };
  useShortcuts("workspace", [{ ...paneKeys.terminal, editing, run: toggle }]);
  const about = running && `running: ${running}`;
  return (
    <div className="terminal-split">
      <button
        type="button"
        className={`outline header-action terminal-button ${running ? "terminal-live" : ""}`}
        aria-label="Terminal"
        aria-description={about || undefined}
        aria-pressed={isOpen}
        aria-keyshortcuts={ariaKeys(paneKeys.terminal)}
        data-tip={`Terminal ${label(paneKeys.terminal)}${about && ` · ${about}`}`}
        data-always-tip={running !== "" || undefined}
        onClick={toggle}
      >
        <TerminalIcon />
        <span>Terminal</span>
        <kbd aria-hidden>{label(paneKeys.terminal)}</kbd>
      </button>
      {place && repository && (
        <RunMenu
          place={place}
          repositoryName={repository.name}
          hasSeveral={repositories.length > 1}
          className="outline terminal-caret"
          label="Run a command"
          onRun={() => {
            if (!isOpen) panes.show(discussion.id, { type: "terminal", commandIn: place.repositoryId });
          }}
        >
          <Icon name="down" small />
        </RunMenu>
      )}
    </div>
  );
}
