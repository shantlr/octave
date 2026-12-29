import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon, Menu } from "../../../src/renderer/controls.tsx";
import "../../../src/renderer/right-pane.css";
import "../../../src/renderer/style.css";
import { OpenInItem, OpenInMenu, useOpenIn } from "../../../src/renderer/terminal/open-in.tsx";
import { useShortcuts } from "../../../src/renderer/ui/keys.ts";

interface HostDiscussion {
  id: string;
  title: string;
  hasImplementation: boolean;
}

declare global {
  interface Window {
    openInHost: { getDiscussions: () => Promise<HostDiscussion[]> };
  }
}

function Host({ discussions }: { discussions: HostDiscussion[] }) {
  const [selectedId, setSelectedId] = useState(discussions[0]!.id);
  const [draft, setDraft] = useState("");
  const { id, title, hasImplementation } = discussions.find((discussion) => discussion.id === selectedId)!;
  const openIn = useOpenIn();
  useShortcuts("workspace", [{ key: "o", disabled: !hasImplementation, run: () => void openIn.open() }]);

  return (
    <div className="app">
      <nav className="sidebar" style={{ width: 230 }}>
        <div className="brand">Octave</div>
        <ul>
          {discussions.map((entry) => (
            <li key={entry.id}>
              <button className="discussion" aria-current={entry.id === id} onClick={() => setSelectedId(entry.id)}>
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
              </Menu>
            </span>
            <OpenInMenu key={id} discussionId={id} control={openIn} />
          </header>
          <div className="thread">
            <div className="column">
              <h1>{title}</h1>
            </div>
          </div>
          <div className="composer">
            <textarea aria-label="Message" placeholder="Write a message. O is a letter here." value={draft} onChange={({ target }) => setDraft(target.value)} />
          </div>
        </main>
      </div>
    </div>
  );
}

const discussions = await window.openInHost.getDiscussions();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Host discussions={discussions} />
  </StrictMode>,
);
