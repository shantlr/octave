import type { AgentDefault, QueueHold, Run, Steer } from "@octave/contracts";
import { useState } from "react";
import { explainReturned, explainSteer } from "./agent-choice.tsx";
import { MessageText } from "./review/message-text.tsx";
import { forgetSubmission } from "./submissions.ts";

/** On their way to the agent. They stand where they will be when the agent reads them. */
export function PendingMessages({ steers, isWaiting, agentName }: { steers: Steer[]; /** The agent waits for a permission. */ isWaiting: boolean; agentName: string }) {
  return steers.map(({ id, text }) => (
    <div key={id} className="follow-up" role="group" aria-label={isWaiting ? "Message waiting for permission" : "Message on its way"}>
      <div className="follow-up-bubble">
        <MessageText text={text} />
        {!isWaiting && <SendingCue agentName={agentName} />}
      </div>
      {isWaiting && <small>Waiting for your answer above. This message won’t answer the permission request.</small>}
    </div>
  ));
}

function SendingCue({ agentName }: { agentName: string }) {
  const [expanded, setExpanded] = useState(false);
  const label = `Sending to ${agentName}`;
  return (
    <>
      <button
        className="sending-cue"
        aria-label={label}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        onBlur={() => setExpanded(false)}
        onKeyDown={event => {
          if (event.key !== "Escape" || !expanded) return;
          event.preventDefault();
          setExpanded(false);
        }}
      />
      <span role="tooltip">{label}</span>
    </>
  );
}

const holds: Record<QueueHold, string> = {
  stopped: "Not sent, because you stopped the reply before it.",
  attention: "Not sent, because the reply before it did not finish.",
  refused: "Could not be sent with this agent. Choose another one, or send it again.",
};

interface QueuedProps extends Pick<UndeliveredProps, "steers" | "live" | "agent" | "onEditing" | "onEdited"> {
  /** A message above it needs a decision first. */
  isBlocked: boolean;
  coreStopped: boolean;
}

/** Messages that wait in Octave, in the order in which they go out. */
export function QueuedMessages({ steers, ...props }: QueuedProps) {
  if (steers.length === 0) return null;
  return (
    <section className="queued" aria-label="Queued messages">
      {steers.map((steer) => <Queued key={steer.id} steer={steer} {...props} />)}
    </section>
  );
}

function Queued({ steer, live, agent, isBlocked, coreStopped, onEditing, onEdited }: Omit<QueuedProps, "steers"> & { steer: Steer }) {
  const { isBusy, problem, attempt, edit } = useDecision(steer, onEditing, onEdited);
  const isOff = coreStopped || isBusy;
  const why = isBlocked ? "Waits for your decision about the message above" : steer.hold ? holds[steer.hold] : live?.outage?.state === "unattached" ? "Queued. Waits until the agent from before is done" : live?.outage && live.outage.state !== "slow" ? "Queued. Sends when the connection is back and the reply is finished" : "Queued. Sends when the reply is finished";
  return (
    <div className="pending-message" role="group" aria-label="Queued message">
      <MessageText text={steer.text} />
      <small role="status">{problem || why}</small>
      <div className="choices">
        <button className="quiet" disabled={isOff} onClick={() => void attempt(() => window.octave.resolveSteer(steer.id, "discard"))}>
          Cancel message
        </button>
        <button className="quiet" disabled={isOff} onClick={() => void edit()}>
          Edit
        </button>
        {steer.hold && !live && !isBlocked && (
          <button className="outline" disabled={isOff} onClick={() => void attempt(() => window.octave.resendSteer(steer.id, agent))}>
            Send now
          </button>
        )}
      </div>
    </div>
  );
}

/** What a person decides about a message that no agent has. */
function useDecision(steer: Steer, onEditing: UndeliveredProps["onEditing"], onEdited: UndeliveredProps["onEdited"]) {
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState("");
  /** The card leaves with the event of the core. A lost answer can be asked for again, because the core does each of these once. */
  const attempt = async (work: () => Promise<{ status: "accepted" } | Parameters<typeof explainSteer>[0]>) => {
    setIsBusy(true);
    const result = await work().catch(() => undefined);
    setIsBusy(false);
    setProblem(result?.status === "accepted" ? "" : result ? explainSteer(result) : "That did not work. Try again.");
    return result?.status === "accepted";
  };
  const edit = async () => {
    onEditing(steer.id);
    const isDone = await attempt(() => window.octave.resolveSteer(steer.id, "edit"));
    if (!isDone) return onEditing(undefined);
    // The same words are a new message from now on.
    forgetSubmission(steer.discussionId, steer.id);
    onEdited();
  };
  return { isBusy, problem, attempt, edit };
}

interface UndeliveredProps {
  steers: Steer[];
  /** The run that a message would go to now. */
  live: Run | undefined;
  /** The agent that gets the next message when nobody works. */
  agent: AgentDefault;
  /** Another message has no verdict yet, or the core is gone. */
  disabled: boolean;
  nameOf: (runId: string) => string;
  /** This text goes back to the draft, so nobody can type into it until the card has left. Undefined when that failed. */
  onEditing: (steerId: string | undefined) => void;
  /** The text is on its way into the draft. */
  onEdited: () => void;
}

/** What the agent did not get, or may not have got. It stays until the person decides. */
export function UndeliveredMessages({ steers, ...props }: UndeliveredProps) {
  return steers.map((steer) => <Undelivered key={steer.id} steer={steer} {...props} />);
}

function Undelivered({ steer, live, agent, disabled, nameOf, onEditing, onEdited }: Omit<UndeliveredProps, "steers"> & { steer: Steer }) {
  const { isBusy, problem, attempt, edit } = useDecision(steer, onEditing, onEdited);
  const name = nameOf(steer.runId);
  const isReturned = steer.status === "returned";
  const isOff = disabled || isBusy;

  return (
    <section className="undelivered" aria-label={isReturned ? "Message not delivered" : "Message with unknown delivery"}>
      <MessageText text={steer.text} />
      <p className="why" role="status">
        {problem || (isReturned ? explainReturned(steer, name) : `Nobody knows whether ${name} read this. Sending it again can repeat it.`)}
      </p>
      <div className="choices">
        <button className="quiet" disabled={isOff} onClick={() => void attempt(() => window.octave.resolveSteer(steer.id, "discard"))}>
          Discard
        </button>
        <button className="quiet" disabled={isOff} onClick={() => void edit()}>
          Edit
        </button>
        <button
          className="outline"
          disabled={isOff || live?.status === "stopping" || (!live && !agent)}
          title={live || agent ? undefined : "Choose a model below first"}
          onClick={() => void attempt(() => window.octave.resendSteer(steer.id, agent))}
        >
          {isReturned ? "Send now" : "Send again"}
        </button>
      </div>
    </section>
  );
}
