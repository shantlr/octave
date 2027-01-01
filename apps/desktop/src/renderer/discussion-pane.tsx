import { useWorkspaceFields } from "./workspace.ts";
import { useState } from "react";
import { experimentOf, resolveAgent, type Brief, type Discussion, type Project } from "@octave/contracts";
import { BriefPane } from "./brief/brief-pane.tsx";
import type { BriefControl } from "./brief/use-brief.ts";
import { FilePane } from "./files/file-pane.tsx";
import { LinkedNotes } from "./ideas/linked-notes.tsx";
import type { IdeasControl } from "./ideas/use-ideas.ts";
import { MockupPane } from "./implementation/mockup-pane.tsx";
import { ScopePane } from "./implementation/scope-pane.tsx";
import { KnowledgePane } from "./knowledge/knowledge-pane.tsx";
import type { KnowledgeControl } from "./knowledge/use-knowledge.ts";
import type { DiscussionPanes } from "./panes.ts";
import { LinkedSession } from "./linked-session/linked-session.tsx";
import { PaneMotion } from "./right-pane.tsx";
import { SourcePane } from "./reply-sources/source-pane.tsx";
import type { KnowledgeByReply } from "./reply-sources/use-reply-knowledge.ts";
import { ReviewPane } from "./review/review-app.tsx";
import { Studio } from "./studio/studio.tsx";
import { TerminalPane } from "./terminal/terminal-pane.tsx";
import type { StudioControl } from "./studio/use-studio.ts";

interface Props {
  discussion: Discussion;
  project: Project;
  coreStopped: boolean;
  memoryVersion: number;
  panes: DiscussionPanes;
  ideas: IdeasControl;
  studio: StudioControl;
  brief: BriefControl;
  onBrief: (brief: Brief) => void;
  onHandoff: (revision?: import("@octave/contracts").BriefRevision) => void;
  knowledge: KnowledgeControl;
  /** Opens the knowledge of the project: a topic, or the rules. */
  onKnowledge: (topic?: string) => void;
  replyKnowledge: KnowledgeByReply;
  onOpenIdea: (id: string) => void;
  /** Leaves this discussion for another one. */
  onOpenSession: (discussionId: string) => unknown;
}

export function DiscussionPane({ discussion, project, coreStopped, memoryVersion, panes, ideas, studio, brief, onBrief, onHandoff, knowledge, onKnowledge, replyKnowledge, onOpenIdea, onOpenSession }: Props) {
  const defaults = useWorkspaceFields(({ catalog, defaultAgent, implementations }) => ({ catalog, defaultAgent, exploring: experimentOf(implementations.find(item => item.discussionId === discussion.id))?.started === false }));
  const { id } = discussion;
  const pane = panes.active(id);
  // This starts anew with each discussion. What was open there stays where it was, and what was on its way out is gone.
  const [initial] = useState(pane);
  if (!pane || (pane === initial && pane.isLeaving)) return null;
  const close = () => panes.close(id);
  let content;
  switch (pane.type) {
    case "ideas":
      content = <LinkedNotes discussion={discussion} control={ideas} coreStopped={coreStopped} onOpenIdea={onOpenIdea} />;
      break;
    case "file":
      content = <FilePane discussionId={pane.from ?? id} target={pane.target} image={pane.image} selected={pane.selected} onSelect={(path) => panes.selectFile(id, path)} onClose={close} />;
      break;
    case "source":
      content = <SourcePane discussionId={id} source={pane.source} isLeaving={pane.isLeaving === true} knowledge={replyKnowledge.get(pane.source.runId)} panes={panes} />;
      break;
    case "session":
      content = <LinkedSession discussionId={id} sessionId={pane.sessionId} opened={pane !== initial && !pane.isLeaving ? pane : undefined} panes={panes} onOpen={onOpenSession} />;
      break;
    case "scope":
      content = <ScopePane discussionId={id} panes={panes} />;
      break;
    case "mockup":
      content = <MockupPane key={pane.brief.revisionId} discussionId={id} brief={pane.brief} isLeaving={pane.isLeaving === true} panes={panes} />;
      break;
    case "review":
      if (defaults.exploring) return null;
      content = (
        <ReviewPane
          focusOnOpen={pane !== initial && !pane.isLeaving && pane.fromShortcut === true}
          key={id}
          discussionId={id}
          initialWidth={panes.reviewWidth ?? Math.round(window.innerWidth * 0.56)}
          onWidth={panes.setReviewWidth}
          turnId={panes.turnOf(id)}
          onTurn={(runId) => panes.setTurn(id, runId)}
          tab={panes.reviewTabOf(id)}
          onTab={(tab) => panes.setReviewTab(id, tab)}
          wantedId={panes.jump?.discussionId === id ? panes.jump.id : undefined}
          onHandled={panes.clearJump}
          onClose={close}
        />
      );
      break;
    case "studio":
      content = <Studio discussion={discussion} control={studio} coreStopped={coreStopped} />;
      break;
    case "terminal":
      content = <TerminalPane discussion={discussion} panes={panes} commandIn={pane.commandIn} />;
      break;
    case "brief":
      content = <BriefPane discussion={discussion} control={brief} studio={studio} panes={panes} coreStopped={coreStopped} onBrief={onBrief} onHandoff={onHandoff} onOpenSession={onOpenSession} />;
      break;
    case "knowledge":
      content = (
        <KnowledgePane
          discussion={discussion}
          agent={resolveAgent(defaults, project, discussion)}
          memoryVersion={memoryVersion}
          control={knowledge}
          onShowAll={onKnowledge}
          coreStopped={coreStopped}
          onShow={({ discussionId, entryId }, excerpt) => void ideas.goTo({ discussionId, entryId, quote: excerpt, start: null })}
        />
      );
      break;
  }
  return <PaneMotion value={{ isStill: pane === initial || pane.isSwitch === true, isLeaving: pane.isLeaving === true, onGone: () => panes.gone(id) }}>{content}</PaneMotion>;
}
