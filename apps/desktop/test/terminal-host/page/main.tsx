import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon, Menu } from "../../../src/renderer/controls.tsx";
import "../../../src/renderer/style.css";
import { OpenInItem, OpenInMenu, useOpenIn } from "../../../src/renderer/terminal/open-in.tsx";
import { useTerminalShortcuts } from "../../../src/renderer/terminal/shortcuts.ts";
import { TerminalButton, TerminalPane } from "../../../src/renderer/terminal/terminal-pane.tsx";

interface HostDiscussion {
  id: string;
  title: string;
  hasImplementation: boolean;
}

declare global {
  interface Window {
    terminalHost: { getDiscussions: () => Promise<HostDiscussion[]>; sendMessage: (id: string, text: string) => Promise<void>; cleanUp: (id: string) => Promise<string> };
  }
}

function Host({ discussions }: { discussions: HostDiscussion[] }) {
  const [selectedId, setSelectedId] = useState(discussions[0]!.id);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  /** The discussion whose terminal the person has just asked for. */
  const [askedFor, setAskedFor] = useState<string>();
  const [width, setWidth] = useState<number>();
  const [messages, setMessages] = useState<Record<string, string[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  const discussion = discussions.find(({ id }) => id === selectedId)!;
  const { id, title, hasImplementation } = discussion;
  const openIn = useOpenIn();

  const toggle = () => {
    setAskedFor(id);
    setOpen((current) => ({ ...current, [id]: !current[id] }));
  };
  useTerminalShortcuts({ onTerminal: toggle, onOpenIn: () => void openIn.open(), isEnabled: hasImplementation });

  const send = () => {
    const text = drafts[id]?.trim();
    if (!text) return;
    setMessages((current) => ({ ...current, [id]: [...(current[id] ?? []), text] }));
    setDrafts((current) => ({ ...current, [id]: "" }));
    void window.terminalHost.sendMessage(id, text);
  };

  return (
    <div className="app">
      <nav className="sidebar" style={{ width: 230 }}>
        <div className="brand">Octave</div>
        <ul>
          {discussions.map((entry) => (
            <li key={entry.id}>
              <button
                className="discussion"
                aria-current={entry.id === id}
                onClick={() => {
                  setAskedFor(undefined);
                  setProblem("");
                  setSelectedId(entry.id);
                }}
              >
                <span className="title">{entry.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="divider" />
      <div className="stage">
        <main className="conversation">
          <header>
            <strong>{title}</strong>
            <span ref={openIn.anchor}>
              <Menu label="Discussion menu" className="quiet" icon={<Icon name="more" />}>
                <OpenInItem control={openIn} disabled={!hasImplementation} />
                <button disabled={!hasImplementation} onClick={() => void window.terminalHost.cleanUp(id).then(setProblem)}>
                  Clean up checkout…
                </button>
              </Menu>
            </span>
            <OpenInMenu key={id} discussionId={id} control={openIn} />
            <span className="also" role="status">
              {problem}
            </span>
            {hasImplementation && <TerminalButton isOpen={open[id] === true} onToggle={toggle} />}
          </header>
          <div className="thread" data-testid="transcript">
            <div className="column">
              <h1>{title}</h1>
              {(messages[id] ?? []).map((text, index) => (
                <div key={index} className="request">
                  <div className="bubble">{text}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="composer">
            <textarea aria-label="Message" placeholder="Write a message. T and O are letters here." value={drafts[id] ?? ""} onChange={({ target }) => setDrafts((current) => ({ ...current, [id]: target.value }))} onKeyDown={(event) => event.key === "Enter" && (event.preventDefault(), send())} />
          </div>
        </main>
        {hasImplementation && open[id] && (
          <TerminalPane
            key={id}
            discussionId={id}
            {...(width !== undefined && { initialWidth: width })}
            onWidth={async (next) => setWidth(next)}
            takesFocus={askedFor === id}
            onHide={() => setOpen((current) => ({ ...current, [id]: false }))}
          />
        )}
      </div>
    </div>
  );
}

const discussions = await window.terminalHost.getDiscussions();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Host discussions={discussions} />
  </StrictMode>,
);
