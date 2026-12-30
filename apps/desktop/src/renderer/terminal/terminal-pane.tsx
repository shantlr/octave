import type { Discussion } from "@octave/contracts";
import { terminalWidths, type TerminalPlace } from "@octave/contracts/terminal";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { RepositoryChoice } from "../repository-choice.tsx";
import { RightPane } from "../right-pane.tsx";
import { label, paneKeys } from "../shortcuts.ts";
import { RunMenu } from "./run-menu.tsx";
import { chooseRepository, clearProblem, keyOf, newShell, tabsOf, useTerminalStore, withStarting } from "./store.ts";
import { TabLine } from "./tab-line.tsx";
import { TerminalScreen } from "./terminal-screen.tsx";
import { useTerminalPlaces } from "./use-terminal-places.ts";
import "./terminal.css";

/** Stands beside the conversation. Hiding it only takes the view away, and everything keeps running. */
export function TerminalPane({ discussion, panes, commandIn }: { discussion: Discussion; panes: DiscussionPanes; commandIn: string | undefined }) {
  const { repositories, repository, place } = useTerminalPlaces(discussion);
  const busy = useTerminalStore(useShallow(({ spaces }) => (spaces ?? []).filter(({ discussionId, tabs }) => discussionId === discussion.id && tabs.some(({ status }) => status === "running")).map(({ repositoryId }) => repositoryId)));
  const isLoaded = useTerminalStore(({ spaces }) => spaces !== undefined);
  const close = () => panes.close(discussion.id);
  // Without a screen, nothing has taken the keyboard, and a later one must not. Strict mode mounts twice within the same task.
  useEffect(() => () => queueMicrotask(() => useTerminalStore.setState({ wantsFocus: false })), []);
  const hide = `Hide. Everything keeps running. ${label(paneKeys.terminal)}, or Esc outside the terminal`;
  return (
    <RightPane
      role="region"
      className="terminal-pane"
      label="Terminal"
      resizeLabel="Resize terminal"
      initialWidth={panes.terminalWidth ?? terminalWidths.initial}
      limits={terminalWidths}
      onWidth={async (width) => panes.setTerminalWidth(width)}
      onClose={close}
    >
      <header>
        <Title key={place && keyOf(place)} place={place} />
        {repository && repositories.length > 1 && (
          <RepositoryChoice
            label="Repository"
            options={repositories.map(({ id, name, path }) => ({ id, name, title: path, mark: busy.includes(id) && <i className="dot" data-status="running" role="img" aria-label="Something is running" title="Something is running" /> }))}
            chosen={repository.id}
            onChoose={(id) => chooseRepository(discussion.id, id)}
          />
        )}
        <button type="button" className="quiet" aria-label="Hide terminal" title={hide} onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {place && repository ? (
        <Tabs key={`${keyOf(place)} ${isLoaded}`} place={place} repositoryName={repository.name} hasSeveral={repositories.length > 1} startsShell={commandIn !== repository.id} />
      ) : (
        <div className="terminal-empty">
          <p>This project has no repository yet. Add one in its settings to use the terminal here.</p>
        </div>
      )}
    </RightPane>
  );
}

/** Where the shell is stands in the tooltip. It is looked up again each time somebody reaches for it, because the branch can change. */
function Title({ place }: { place: TerminalPlace | undefined }) {
  const [folder, setFolder] = useState<{ path: string; branch: string | null } | null>(null);
  const look = () => {
    if (place) void window.octaveTerminal.getFolder(place).then(setFolder, () => {});
  };
  const lookOnce = useEffectEvent(look);
  useEffect(() => lookOnce(), []);
  return (
    <h2 title={folder ? [folder.branch, folder.path].filter(Boolean).join("\n") : undefined} onPointerEnter={look}>
      Terminal
    </h2>
  );
}

function Tabs({ place, repositoryName, hasSeveral, startsShell }: { place: TerminalPlace; repositoryName: string; hasSeveral: boolean; startsShell: boolean }) {
  const key = keyOf(place);
  const { spaces, starting, shown, problem } = useTerminalStore(useShallow((state) => ({ spaces: state.spaces, starting: state.starting[key], shown: state.shown[key], problem: state.problems[key] })));
  const tabs = withStarting(tabsOf(spaces, place), starting);
  const front = tabs.find(({ id }) => id === shown) ?? tabs[0];
  const isLoaded = spaces !== undefined;
  /** The tab that is there when the pane opens, or the shell that it starts for itself. Both come with it, without a motion. */
  const still = useRef(front?.id);
  const [last, setLast] = useState({ id: front?.id, fades: false });
  if (last.id !== front?.id) setLast({ id: front?.id, fades: front === undefined || front.id !== still.current || last.fades });
  // Only when it comes into view. After the person has closed the last one, there is a choice instead.
  const start = useEffectEvent(() => {
    const state = useTerminalStore.getState();
    if (!startsShell || withStarting(tabsOf(state.spaces, place), state.starting[key]).length > 0) return;
    still.current = crypto.randomUUID();
    newShell(place, still.current);
  });
  useEffect(() => {
    if (isLoaded) start();
  }, [isLoaded]);

  return (
    <>
      <TabLine place={place} repositoryName={repositoryName} hasSeveral={hasSeveral} tabs={tabs} shownId={front?.id} stillId={still.current} />
      {problem && (
        <p className="terminal-problem" role="alert">
          <span>{problem}</span>
          <button type="button" className="quiet" aria-label="Dismiss" onClick={() => clearProblem(place)}>
            <Icon name="close" />
          </button>
        </p>
      )}
      {front ? (
        <TerminalScreen key={front.id} place={place} tabId={front.id} isStarting={starting?.includes(front.id) ?? false} fades={last.fades} />
      ) : (
        isLoaded && (
          <div className="terminal-empty" data-fades={last.fades || undefined}>
            <p>Nothing is open here.</p>
            <button type="button" className="outline" onClick={() => newShell(place)}>
              New shell
            </button>
            <RunMenu place={place} repositoryName={repositoryName} hasSeveral={hasSeveral} className="outline">
              Run a command
            </RunMenu>
          </div>
        )
      )}
    </>
  );
}
