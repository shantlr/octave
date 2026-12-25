import { sidebarWidths, type InstanceSummary } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Conversation } from "./conversation.tsx";
import { Sidebar } from "./sidebar.tsx";
import { useWorkspace } from "./workspace.ts";

export function App() {
  const [state, dispatch] = useWorkspace();
  const [instance, setInstance] = useState<InstanceSummary>();
  const { workspace, selectedId, unread, coreStopped } = state;
  const isReady = instance !== undefined && (workspace !== undefined || coreStopped);

  useEffect(() => {
    void window.octave.getInstance().then(setInstance);
  }, []);

  // The window appears only after its first complete screen has been drawn.
  useEffect(() => {
    if (isReady) void window.octave.reportReady();
  }, [isReady]);

  if (!isReady) return null;

  const select = (discussionId: string) => dispatch({ type: "selected", discussionId });
  const discussion = workspace?.discussions.find(({ id }) => id === selectedId);

  return (
    <div className="app">
      <Sidebar initialWidth={workspace?.sidebarWidth ?? sidebarWidths.initial} instance={instance} workspace={workspace} selectedId={selectedId} unread={unread} onSelect={select} />
      {workspace && discussion ? (
        <Conversation
          key={discussion.id}
          discussion={discussion}
          workspace={workspace}
          coreStopped={coreStopped}
          onDraft={(text) => dispatch({ type: "draft", discussionId: discussion.id, text })}
        />
      ) : (
        <main className="blank">
          <h1>{coreStopped ? "Octave stopped working" : "No discussions yet"}</h1>
          <p>{coreStopped ? "Quit and start Octave again. Your work is saved." : "This profile is empty."}</p>
        </main>
      )}
    </div>
  );
}
