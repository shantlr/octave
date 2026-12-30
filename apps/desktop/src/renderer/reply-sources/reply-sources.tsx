import { useWorkspaceFields } from "../workspace.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { skills, type SkillId } from "@octave/agent-acp/instructions";
import type { ReplyKnowledge } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes, ReplySource } from "../panes.ts";
import "./reply-sources.css";

interface ReplySourcesProps {
  runId: string;
  discussionId: string;
  knowledge: ReplyKnowledge | undefined;
  panes: DiscussionPanes;
}

const chipId = ({ runId, name }: ReplySource) => `source-${name}-${runId}`;
export const sourcePaneId = "reply-source";

/** For the keyboard, when the pane closes. The chip can be gone by then. */
export const focusChip = (source: ReplySource) => document.getElementById(chipId(source))?.focus({ preventScroll: true });

/** Every new session gets the instructions of all skills, so only what the reply made or changed shows that one was used. */
function usedSkills(runId: string, { designs, briefWork }: Pick<WorkspaceData, "designs" | "briefWork">) {
  const isUsed: Record<SkillId, boolean> = {
    studio: designs.replyDesigns?.some((change) => change.runId === runId) ?? false,
    brief: briefWork.updates.some((update) => update.runId === runId && update.author === "agent"),
  };
  return (Object.keys(isUsed) as SkillId[]).filter((id) => isUsed[id]);
}

/** What was sent counts. A reply that only saved something says so. */
const countOf = ({ sent, saved }: ReplyKnowledge) => (sent.length > 0 ? `${sent.length}` : `${saved.length} saved`);

/** The skills and the knowledge around a reply, from what Octave has on record. */
export function ReplySources({ runId, discussionId, knowledge, panes }: ReplySourcesProps) {
  const workspace = useWorkspaceFields(({ designs, briefWork }) => ({ designs, briefWork }));
  const used = usedSkills(runId, workspace);
  if (used.length === 0 && !knowledge) return null;
  const shown = panes.sourceOf(discussionId);
  const chip = (name: ReplySource["name"], label: string) => {
    const source = { runId, name };
    const isShown = shown?.runId === runId && shown.name === name;
    return (
      <button key={name} id={chipId(source)} type="button" data-kind={name === "knowledge" ? "knowledge" : "skill"} aria-expanded={isShown} aria-controls={isShown ? sourcePaneId : undefined} onClick={() => (isShown ? panes.close(discussionId) : panes.show(discussionId, { type: "source", source }))}>
        <Icon name={name === "knowledge" ? "knowledge" : "skill"} small />
        {label}
      </button>
    );
  };
  return (
    <footer className="reply-sources" aria-label="Reply context">
      {used.map((id) => chip(id, `Skill · ${skills[id].name}`))}
      {knowledge && chip("knowledge", `Knowledge · ${countOf(knowledge)}`)}
    </footer>
  );
}
