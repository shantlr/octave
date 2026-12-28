import { skills } from "@octave/agent-acp/instructions";
import type { ReplyKnowledge, ReplyKnowledgeItem } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type CSSProperties } from "react";
import { Icon } from "../controls.tsx";
import { Rendered } from "../markdown.tsx";
import type { DiscussionPanes, ReplySource } from "../panes.ts";
import { useResizableWidth } from "../resize.ts";
import { useShortcuts } from "../ui/keys.ts";
import { focusChip, sourcePaneId } from "./reply-sources.tsx";

const widths = { min: 280, max: 560 };
const initialWidth = () => Math.round(Math.max(320, Math.min(410, window.innerWidth * 0.32)));
/** Beside the pane, the conversation stays wide enough to read and write in. The styles keep to the same number. */
const conversationWidth = 320;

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
  const pane = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize source details",
    initial: panes.sourceWidth ?? initialWidth(),
    limits: widths,
    side: "right",
    save: async (next) => panes.setSourceWidth(next),
    room: () => pane.current!.offsetWidth + pane.current!.parentElement!.querySelector<HTMLElement>(".conversation")!.offsetWidth - conversationWidth,
  });

  useEffect(() => {
    if (!isLeaving) closeButton.current!.focus();
  }, [runId, name, isLeaving]);

  const { closeSource } = panes;
  const close = () => {
    if (isLeaving) return;
    closeSource(discussionId);
    focusChip(source);
  };
  useShortcuts("workspace", [{ key: "Escape", editing: true, run: close }]);

  const reportGone = useEffectEvent(() => panes.close(discussionId));
  useLayoutEffect(() => {
    if (!isLeaving) return;
    let isCurrent = true;
    // Without motion there is nothing to wait for.
    void Promise.allSettled(pane.current!.getAnimations().map(({ finished }) => finished)).then(() => isCurrent && reportGone());
    return () => {
      isCurrent = false;
    };
  }, [isLeaving]);

  const isKnowledge = name === "knowledge";
  return (
    <>
      <div className="divider" {...dividerProps} />
      <aside ref={pane} id={sourcePaneId} className="source-pane" data-leaving={isLeaving || undefined} inert={isLeaving} aria-labelledby="source-title" style={{ width, "--width": `${width}px` } as CSSProperties}>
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
      </aside>
    </>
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
