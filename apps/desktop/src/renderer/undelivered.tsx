import type { AgentDefault, Run, Steer } from "@octave/contracts";
import { useState } from "react";
import { explainSteer } from "./agent-choice.tsx";
import { MessageText } from "./review/message-text.tsx";
import { forgetSubmission } from "./submissions.ts";

/** On their way to the agent. They stand where they will be when the agent reads them. */
export function PendingMessages({ steers, isWaiting, agentName }: { steers: Steer[]; /** The agent waits for a permission. */ isWaiting: boolean; agentName: string }) {
  return steers.map(({ id, text }) => (
    <div key={id} className="pending-message" role="group" aria-label="Message on its way">
      <MessageText text={text} />
      <small>{isWaiting ? "Waits for your answer above. It does not answer the request." : `On its way to ${agentName}`}</small>
    </div>
  ));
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
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const name = nameOf(steer.runId);
  const isReturned = steer.status === "returned";
  const isOff = disabled || isBusy;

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

  return (
    <section className="undelivered" aria-label={isReturned ? "Message not delivered" : "Message with unknown delivery"}>
      <MessageText text={steer.text} />
      <p className="why" role="status">
        {problem || (isReturned ? `Not delivered. ${name} never read this.` : `Nobody knows whether ${name} read this. Sending it again can repeat it.`)}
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
          title={live || agent ? undefined : "Choose an agent below first"}
          onClick={() => void attempt(() => window.octave.resendSteer(steer.id, agent))}
        >
          {isReturned ? "Send now" : "Send again"}
        </button>
      </div>
    </section>
  );
}
