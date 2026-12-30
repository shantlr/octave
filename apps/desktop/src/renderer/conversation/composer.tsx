import { useDraft, useWorkspaceStore } from "../workspace.ts";
import { AgentPicker } from "../ui/agent-picker.tsx";
import { useAttachments } from "../attachments.tsx";
import { InventoryButton } from "../inventory/inventory-popover.tsx";
import { Permissions } from "../implementation/permissions.tsx";
import { findSelectionProblem, maxMessageLength, renderMessage, withSelectedDesign, type AgentCatalog, type AgentDefault, type AgentQuota, type AgentSelection, type CodeComment, type Discussion, type SelectedDesign, type WorkspaceSnapshot } from "@octave/contracts";
import { useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { describeAgent, explainNoAgents, explainRejection, explainSteer, problems } from "../agent-choice.tsx";
import { Icon } from "../controls.tsx";
import { ariaKeys, send as sendShortcut, isSendShortcut, sendKey } from "../shortcuts.ts";
import { sendDraft } from "../submissions.ts";
import { Subscriptions } from "../subscriptions.tsx";
import type { PassageDraft } from "../use-comment-draft.ts";
import type { DiscussionActivity } from "./activity.ts";
import { QuickReplies, SelectedReplies } from "./quick-replies.tsx";
import { withReplies } from "./selected-replies.ts";
import { useSelectedReplies } from "./selectors.ts";

interface ComposerProps {
  replySlot: HTMLDivElement | null;
  permissions: WorkspaceSnapshot["projects"][number] | undefined;
  discussion: Discussion;
  agent: AgentDefault;
  projectAgent: AgentDefault;
  catalog: AgentCatalog;
  passageDraft: PassageDraft;
  codeComments: CodeComment[];
  /** Goes along with every message. */
  selected: SelectedDesign | undefined;
  /** The message as the agent of this backend gets it. Undefined when the selected page could not be read. */
  withSelected: (text: string, backendId: string) => Promise<string | undefined>;
  message: RefObject<HTMLTextAreaElement | null>;
  activity: DiscussionActivity;
  /** A message is on its way back into the draft. */
  isEditing: boolean;
  blocked: string | undefined;
  placeholder: string;
  quotas: AgentQuota[];
  coreStopped: boolean;
  isNew: boolean;
}

export function Composer({ replySlot, permissions, discussion, agent, projectAgent, catalog, quotas, passageDraft, codeComments, selected, withSelected, message, activity, isEditing, blocked, placeholder, coreStopped, isNew }: ComposerProps) {
  const discussionId = discussion.id;
  const written = useDraft(discussionId);
  const draft = written.text;
  const clearSubmitted = useWorkspaceStore(state => state.clearSubmitted);
  const holdDraft = useWorkspaceStore(state => state.holdDraft);
  const dispatch = useWorkspaceStore(state => state.dispatch);
  const selectedReplies = useSelectedReplies(discussionId);
  const own = withReplies(selectedReplies, draft);
  const { live, pending, workerName, isSettling, hasEarlier } = activity;
  const [sendProblem, setProblem] = useState("");
  const problem = sendProblem || written.problem;
  const selectionProblem = agent ? findSelectionProblem(catalog, agent) : undefined;

  const noAgents = explainNoAgents(catalog);

  const change = (text: string) => {
    if (sendProblem) setProblem("");
    written.edit(text);
  };

  const attachments = useAttachments(message, discussionId, draft, maxMessageLength, change, coreStopped || isEditing);
  const { comments } = passageDraft;
  const whole = comments ? renderMessage(own, comments, codeComments) : "";
  // A page that does not fit stays out, and leaves this note instead.
  const isTooLong = (selected ? withSelectedDesign(selected, whole, selected.path === null ? "too-long" : undefined) : whole).length > maxMessageLength;
  /** The page may have to be read first. A second key press meanwhile is not a second message. */
  const isSending = useRef(false);
  /** A message to a working agent goes to that agent, whatever is chosen for the next reply. */
  const hasReceiver = live ? live.status !== "stopping" : blocked === undefined && !isSettling && agent !== null && !selectionProblem;
  const available = !attachments.saving && !coreStopped && !isEditing && hasReceiver;
  const ready = available && comments !== undefined && !isTooLong;
  const canSend = ready && whole.trim() !== "";
  const latest = activity.runs.at(-1);
  const suggested = !live && latest?.status === "completed" && latest.id === replySlot?.dataset.reply ? latest.quickReplies : undefined;
  const choices = discussion.focus ? suggested?.filter(choice => choice !== "Finish thread" && choice !== "Keep discussing") : suggested;
  const select = (labels: readonly string[]) => {
    setProblem("");
    dispatch({ type: "replies-selected", discussionId, labels });
  };
  const send = async () => {
    const backendId = (live?.agent ?? agent)?.backendId;
    if (!canSend || isSending.current || backendId === undefined) return;
    isSending.current = true;
    const parts = { text: draft, ...(selectedReplies.length > 0 && { returned: own }), commentIds: [...comments, ...codeComments].map((comment) => comment.id) };
    try {
      const text = await withSelected(whole, backendId);
      if (text === undefined) return setProblem("The selected mockup could not be read, so nothing was sent. Try again.");
      if (text.length > maxMessageLength) return setProblem("Too long to send. Shorten it or remove a comment.");
      if (live) {
        const result = await sendDraft(discussionId, text, (id) => window.octave.steerRun(discussionId, live.id, id, text, parts));
        if (result.status === "rejected") return setProblem(explainSteer(result));
      } else if (agent) {
        const result = await sendDraft(discussionId, text, (id) => window.octave.submitMessage(discussionId, id, text, agent, parts));
        if (result.status === "rejected") return setProblem(explainRejection(result));
      } else return;
      setProblem("");
      clearSubmitted(discussionId, draft);
      // One that was selected while this was on its way belongs to the next message.
      const current = useWorkspaceStore.getState().selectedReplies[discussionId] ?? [];
      dispatch({ type: "replies-selected", discussionId, labels: current.filter((label) => !selectedReplies.includes(label)) });
    } catch {
      holdDraft(discussionId, draft);
      setProblem("Your message was not sent.");
    } finally {
      isSending.current = false;
    }
  };

  const stoppable = live?.id ?? pending[0]?.runId;
  const stop = async (runId: string) => {
    const result = await window.octave.cancelRun(runId).catch(() => undefined);
    if (result?.status === "rejected" && result.reason === "unreachable") setProblem(`Octave cannot reach ${workerName}, so it could not be stopped.`);
  };
  const hint = () => {
    if (coreStopped) return `Octave stopped working. Quit and start it again. ${problem || "Your work is saved."}`;
    if (!comments) return passageDraft.reason;
    if (problem) return problem;
    if (live?.status === "stopping") return "Stopping. Your text stays here.";
    if (isSettling) return `Checking whether ${workerName} read your message`;
    if (!live && blocked !== undefined) return blocked;
    if (!live && (!agent || selectionProblem) && noAgents) return noAgents;
    if (!live && !agent) return "Choose an agent to send";
    if (!live && selectionProblem) return problems[selectionProblem];
    if (isTooLong) return "Too long to send. Shorten it or remove a comment.";
    const count = comments.length + codeComments.length;
    const what = count === 0 ? "" : `Sends ${own.trim() ? "with " : ""}${count} ${count === 1 ? "comment" : "comments"}`;
    if (live?.outage || hasEarlier) return `${what || "Goes"} into the queue`;
    if (live?.status === "waiting") return `${what && `${what}. `}The request still needs its own answer.`;
    return live ? "" : what;
  };

  const picked = selectedReplies.length ? `${selectedReplies.length} selected` : "";
  const status = problem || coreStopped || isTooLong ? hint() : [picked, hint()].filter(Boolean).join(" · ");
  const sendOnShortcut = (event: KeyboardEvent) => {
    if (!isSendShortcut(event)) return;
    event.preventDefault();
    // A key that is still down from saving a comment must not send it as well.
    if (!event.repeat) void send();
  };

  return (
    <form
      className="composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send();
      }}
    >
      {replySlot && !!choices?.length && (
        <QuickReplies slot={replySlot} choices={choices} selected={selectedReplies} disabled={coreStopped} onKeyDown={sendOnShortcut} onSelect={select} onCleared={() => message.current?.focus()} />
      )}
      <SelectedReplies
        labels={selectedReplies}
        disabled={coreStopped}
        onKeyDown={sendOnShortcut}
        onRemove={(label) => {
          select(selectedReplies.filter((item) => item !== label));
          // The button under the pointer or the focus goes away with its reply.
          const choice = [...(replySlot?.querySelectorAll<HTMLElement>("[aria-pressed]") ?? [])].find((item) => item.textContent === label);
          (choice ?? message.current)?.focus({ preventScroll: true });
        }}
      />
      {attachments.list}
      <textarea
        {...attachments.events}
        ref={message}
        aria-label="Message"
        placeholder={placeholder}
        autoFocus={isNew}
        maxLength={attachments.maxLength}
        value={attachments.body}
        readOnly={coreStopped || isEditing}
        onChange={(event) => attachments.edit(event.target.value)}
        onKeyDown={sendOnShortcut}
      />
      <div className="actions">
        {attachments.controls}
        {attachments.error}
        <AgentChoice discussion={discussion} agent={agent} projectAgent={projectAgent} catalog={catalog} quotas={quotas} workerName={live && workerName} isMissing={!agent || selectionProblem !== undefined} disabled={coreStopped} />
        <InventoryButton discussion={discussion} agent={agent} catalog={catalog} lastRun={latest} disabled={coreStopped} />
        {permissions && <Permissions project={permissions} active={live} disabled={coreStopped || live?.status === "stopping" || isSettling} />}
        {/* Its own place, so a click on Stop can never land on Send when the reply ends at that moment. */}
        <button type="button" className="outline stop" style={{ visibility: live || isSettling ? "visible" : "hidden" }} disabled={coreStopped || live?.status === "stopping"} onClick={() => stoppable && void stop(stoppable)}>
          {live?.outage?.state === "unsent" ? "Cancel" : "Stop"}
        </button>
        <span role="status" className={problem ? "problem" : undefined} title={status}>
          {status}
        </span>
        <button className="send" aria-label="Send" title={`Send (${sendKey})`} aria-keyshortcuts={ariaKeys(sendShortcut)} disabled={!canSend}>
          <Icon name="send" />
          <kbd>{sendKey}</kbd>
        </button>
      </div>
    </form>
  );
}

function AgentChoice({ discussion, agent, projectAgent, catalog, quotas, workerName, isMissing, disabled }: Pick<ComposerProps, "discussion" | "agent" | "projectAgent" | "catalog" | "quotas"> & { /** Set while an agent works. */ workerName: string | undefined; isMissing: boolean; disabled: boolean }) {
  const [hasFailed, setHasFailed] = useState(false);
  const choose = (value: AgentSelection | string) => {
    window.octave.chooseAgent(discussion.id, typeof value === "string" ? null : value).then(
      ({ status }) => setHasFailed(status !== "accepted"),
      () => setHasFailed(true),
    );
  };
  return (
    <AgentPicker label="Agent for this discussion" disabled={disabled} missing={isMissing} agent={agent} catalog={catalog} value={discussion.agent ?? "project"} others={[{ value: "project", label: projectAgent ? `Project default · ${describeAgent(catalog, projectAgent)}` : "Choose an agent" }]} onChange={choose}>
      <small>{hasFailed ? "The choice was not saved. Try again." : workerName ? `Applies from the next reply. Until then, your messages go to ${workerName}.` : "Applies from the next message in this discussion."}</small>
      <Subscriptions catalog={catalog} quotas={quotas} backendId={agent?.backendId} />
    </AgentPicker>
  );
}
