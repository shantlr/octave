import { ProcessWarning } from "./process-warning.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { branchNameOf, choicesFor, isPreparing, type Completion, type Implementation, type ImplementationChoice } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Outcome } from "../completion/outcome.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { Icon } from "../controls.tsx";
import { ApprovedBrief, type OnFold } from "./approved-brief.tsx";
import { Button } from "../ui/button.tsx";
import "./implementation.css";
import { choiceHints, describeWorker, explain, nameChoice, scopeName, shortCommit } from "./words.ts";

interface IntroductionProps {
  implementation: Implementation;
  disabled: boolean;
  /** Something was sent already, so the end of the discussion shows the preparation. */
  isUnderway: boolean;
  panes: DiscussionPanes;
  onFold: OnFold;
  onScope: () => void;
  onPlanning: (discussionId: string) => void;
}

/** Stands at the beginning of the discussion: what is done, where, and how far the preparation is. */
export function ImplementationIntroduction({ implementation, disabled, isUnderway, panes, onFold, onScope, onPlanning }: IntroductionProps) {
  const workspace = useWorkspaceFields(({ discussions, catalog }) => ({ discussions, catalog }));
  const { scope, planningDiscussionId, repositoryName, branch, baseRef, base, targetRef, status, setup } = implementation;
  const planning = workspace.discussions.find(({ id }) => id === planningDiscussionId);
  return (
    <section className="implementation" aria-label="Implementation">
      <p className="eyebrow">
        <Icon name="implementation" small /> Implementation
      </p>
      <h1>{scope.title}</h1>
      <p className="facts">
        {describeWorker(workspace.catalog, implementation)} · {repositoryName}
        {branch && (
          <>
            {" "}
            · <code>{branch}</code>
          </>
        )}{" "}
        · from {branchNameOf(baseRef)} <code>{shortCommit(base)}</code>
        {targetRef && ` · goes to ${branchNameOf(targetRef)}`}
      </p>
      {scope.type === "brief" ? (
        <ApprovedBrief discussionId={implementation.discussionId} scope={scope} planning={planning} panes={panes} onFold={onFold} onPlanning={onPlanning} />
      ) : (
        <ul className="origin">
          <li>
            <Icon name="check" small />
            <span>{scopeName(implementation)}</span>
            <button type="button" className="quiet" onClick={onScope}>
              Read
            </button>
          </li>
          {planning && (
            <li>
              <Icon name="discussion" small />
              <span title={planning.title}>Started in “{planning.title}”</span>
              <button type="button" className="quiet" onClick={() => onPlanning(planning.id)}>
                Open
              </button>
            </li>
          )}
        </ul>
      )}
      {status !== "started" && !isUnderway && <Preparation implementation={implementation} disabled={disabled} />}
      {status === "started" && setup.state !== "none" && (
        <details className="setup-record">
          <summary>{setup.state === "skipped" ? "The setup was left out" : "Setup done"}</summary>
          <code>{implementation.setupCommand}</code>
          {setup.output && <pre>{setup.output}</pre>}
        </details>
      )}
    </section>
  );
}

type StepState = "done" | "current" | "waiting" | "problem";

/** Above the message field, where a long discussion ends. */
export function ImplementationState({ implementation, disabled, isUnderway, onContinue }: { implementation: Implementation; disabled: boolean; isUnderway: boolean; onContinue: () => void }) {
  if (implementation.completion) return <Completed implementation={implementation} completion={implementation.completion} disabled={disabled} onContinue={onContinue} />;
  if (implementation.status === "started") return <ImplementationIssue implementation={implementation} disabled={disabled} />;
  return isUnderway && <Preparation implementation={implementation} disabled={disabled} />;
}

/** The discussion stays readable. More work gets a checkout and an agent of its own. */
function Completed({ implementation, completion, disabled, onContinue }: { implementation: Implementation; completion: Completion; disabled: boolean; onContinue: () => void }) {
  return (
    <Outcome discussionId={implementation.discussionId} completion={completion} disabled={disabled}>
      {completion.status === "merged" && (
        <button type="button" className="outline" disabled={disabled} onClick={onContinue}>
          New implementation…
        </button>
      )}
    </Outcome>
  );
}

function Preparation({ implementation, disabled }: { implementation: Implementation; disabled: boolean }) {
  const { status, branch, setup, setupCommand } = implementation;
  const isWorking = isPreparing(implementation);
  const step = (isDone: boolean, isCurrent: boolean): StepState => (isDone ? "done" : !isCurrent ? "waiting" : isWorking ? "current" : "problem");
  const isSetupOver = setup.state === "done" || setup.state === "skipped" || setup.state === "none";
  const steps: { name: string; detail?: string; state: StepState }[] = [
    { name: "Checkout", ...(branch && { detail: branch }), state: step(branch !== null, true) },
    ...(setupCommand === null ? [] : [{ name: setup.state === "skipped" ? "Setup left out" : "Setup", detail: setupCommand, state: step(isSetupOver, branch !== null) }]),
    { name: "Agent", state: step(false, branch !== null && isSetupOver) },
  ];
  return (
    <div className="preparation">
      <ol>
        {steps.map(({ name, detail, state }) => (
          <li key={name} data-state={state}>
            <i aria-hidden>{state === "done" ? <Icon name="check" small /> : null}</i>
            <span>{name}</span>
            {detail && <code title={detail}>{detail}</code>}
          </li>
        ))}
      </ol>
      {setup.output && !(isSetupOver && isWorking) && <SetupOutput text={setup.output} />}
      <ImplementationIssue implementation={implementation} disabled={disabled} />
      {status === "preparing" && <p className="status">Making a checkout of its own…</p>}
    </div>
  );
}

function SetupOutput({ text }: { text: string }) {
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => {
    output.current!.scrollTop = output.current!.scrollHeight;
  }, [text]);
  return (
    <pre ref={output} className="setup-output" tabIndex={0} aria-label="Output of the setup">
      {text}
    </pre>
  );
}

function CheckoutProcesses({ processes }: { processes: { command: string; pid: number }[] }) {
  const groups = Map.groupBy(processes, ({ command }) => command);
  const list = (
    <ul className="checkout-processes">
      {[...groups].map(([command, entries]) => (
        <li key={command}>{command} ({entries.length === 1 ? "PID" : "PIDs"} {entries.map(({ pid }) => pid).join(", ")})</li>
      ))}
    </ul>
  );
  if (processes.length <= 5) return list;
  return (
    <details>
      <summary>Show all {processes.length} processes</summary>
      {list}
    </details>
  );
}

/** What is wrong, and everything that the person can do about it. Nothing here happens by itself. */
function ImplementationIssue({ implementation, disabled }: { implementation: Implementation; disabled: boolean }) {
  const [problem, setProblem] = useState("");
  const [isSending, setIsSending] = useState(false);
  if (implementation.issue?.code === "processes-left" && !implementation.completion) return <ProcessWarning key={implementation.id} id={implementation.id} disabled={disabled} />;
  const advisory = implementation.status === "started" && implementation.issue?.code === "writer-unconfirmed";
  const explanation = explain(implementation);
  const choices = choicesFor(implementation);
  if (!explanation && choices.length === 0) return null;
  const decide = async (choice: ImplementationChoice) => {
    setIsSending(true);
    const result = await window.octave.implementations.decide(implementation.id, choice).catch(() => undefined);
    // `not-applicable`: it went on in the meantime, and that arrives as an event.
    setProblem(result ? "" : "That did not reach Octave. Try again.");
    setIsSending(false);
  };
  return (
    <section className="implementation-issue" aria-label={advisory ? "Checkout warning" : "Implementation needs you"} data-quiet={!explanation || undefined}>
      {explanation && (
        <>
          <strong>{explanation.title}</strong>
          {explanation.text && <p>{explanation.text}</p>}
          {implementation.issue?.processes && <CheckoutProcesses processes={implementation.issue.processes} />}
        </>
      )}
      {choices.length > 0 && (
        <div className="answers">
          {choices.map((choice, index) => (
            <Button key={choice} type="button" className={index === 0 && explanation && !advisory ? "primary" : "outline"} disabled={disabled || isSending} onClick={() => decide(choice)}>
              {nameChoice(choice, implementation)}
            </Button>
          ))}
        </div>
      )}
      {choices.map((choice) => choiceHints[choice] && <small key={choice}>{choiceHints[choice]}</small>)}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
