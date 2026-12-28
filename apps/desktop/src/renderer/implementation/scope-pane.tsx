import { splitAttachments } from "@octave/contracts";
import { AttachmentList } from "../attachment-list.tsx";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { BriefInFull, CopyButton } from "./approved-brief.tsx";
import { scopeName } from "./words.ts";

const widths = { min: 320, max: 1100 };

/** The scope beside its implementation, so it can stay open while the work goes on. */
export function ScopePane({ discussionId, panes }: { discussionId: string; panes: DiscussionPanes }) {
  const implementation = useWorkspaceStore((state) => state.workspace?.implementations.find((work) => work.discussionId === discussionId));
  const close = () => panes.close(discussionId);
  // Not while someone writes: the pane is there to be read beside the message.
  useShortcuts("workspace", [{ key: "Escape", run: close }]);
  if (!implementation) return null;
  const { scope } = implementation;
  const name = scopeName(implementation);
  const { body, files } = scope.type === "goal" ? splitAttachments(scope.markdown) : { body: scope.markdown, files: [] };
  return (
    <RightPane className="scope-pane" label={name} resizeLabel={`Resize ${name.toLowerCase()}`} initialWidth={panes.scopeWidth ?? Math.max(widths.min, Math.round(window.innerWidth * 0.36))} limits={widths} onWidth={async (next) => panes.setScopeWidth(next)} onClose={close}>
      <header>
        <h2>{name}</h2>
        {scope.type === "brief" && <small>Ready {scope.number}</small>}
        {body && <CopyButton text={body} label="Copy" />}
        <button type="button" className="quiet" aria-label={`Close ${name.toLowerCase()}`} title="Close (Esc)" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="scope-page" role="region" aria-label={`${name} text`} tabIndex={0}>
        <h1>{scope.title}</h1>
        <AttachmentList files={files} />
        {scope.type === "goal" ? body && <p className="goal-text">{body}</p> : (
          // The mockup takes the place of this pane. Its button goes away, so the focus returns to the one in the header.
          <BriefInFull discussionId={discussionId} scope={scope} panes={panes} onMockup={() => document.querySelector<HTMLElement>("[data-scope]")?.focus()} />
        )}
      </div>
    </RightPane>
  );
}
