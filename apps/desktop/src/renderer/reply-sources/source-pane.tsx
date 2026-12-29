import { skills } from "@octave/agent-acp/instructions";
import type { ReplyKnowledge, ReplyKnowledgeItem } from "@octave/contracts";
import { useEffect, useRef } from "react";
import { Icon } from "../controls.tsx";
import { Rendered } from "../markdown.tsx";
import type { DiscussionPanes, ReplySource } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { focusChip, sourcePaneId } from "./reply-sources.tsx";

const widths = { min: 280, max: 560 };
const initialWidth = () => Math.round(Math.max(320, Math.min(410, window.innerWidth * 0.32)));

interface SourcePaneProps {
  discussionId: string;
  source: ReplySource;
  isLeaving: boolean;
  knowledge: ReplyKnowledge | undefined;
  panes: DiscussionPanes;
}

/** Only what the clicked chip stands for. */
export function SourcePane({ discussionId, source, isLeaving, knowledge, panes }: SourcePaneProps) {
  const { runId, name } = source;
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isLeaving) closeButton.current!.focus();
  }, [runId, name, isLeaving]);

  const close = () => {
    if (isLeaving) return;
    // Someone who writes a message goes on writing.
    const hadFocus = document.activeElement?.closest(".right-pane");
    panes.close(discussionId);
    if (hadFocus) focusChip(source);
  };

  const isKnowledge = name === "knowledge";
  return (
    <RightPane id={sourcePaneId} className="source-pane" aria-labelledby="source-title" resizeLabel="Resize source details" initialWidth={panes.sourceWidth ?? initialWidth()} limits={widths} onWidth={async (next) => panes.setSourceWidth(next)} onClose={close}>
      <header>
        <div>
          <small>{isKnowledge ? "This reply" : "Skill · Octave"}</small>
          <h2 id="source-title">{isKnowledge ? "Project knowledge" : skills[name].name}</h2>
        </div>
        <button ref={closeButton} type="button" className="quiet" aria-label="Close source details" title="Close (Esc)" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {/* A source of its own starts at the top. */}
      <div key={`${runId} ${name}`} className="source-body" role="region" aria-labelledby="source-title" tabIndex={0}>
        {isKnowledge ? <KnowledgeDetails knowledge={knowledge} /> : <Rendered text={skills[name].description} />}
      </div>
    </RightPane>
  );
}

function KnowledgeDetails({ knowledge }: { knowledge: ReplyKnowledge | undefined }) {
  if (!knowledge) return <p>This knowledge is no longer available here.</p>;
  return (
    <>
      <Items title="Sent to the agent" items={knowledge.sent} />
      <Items title="Saved from your message" items={knowledge.saved} />
    </>
  );
}

const notes = { unchanged: undefined, changed: "Changed since. This is how it reads now.", replaced: "Replaced since." };

function Items({ title, items }: { title: string; items: ReplyKnowledgeItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3>
        {title} · {items.length}
      </h3>
      <ul>
        {items.map(({ id, topic, text, since }) => (
          <li key={id}>
            <small>{topic}</small>
            {text}
            {notes[since] && <small className="since">{notes[since]}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}
