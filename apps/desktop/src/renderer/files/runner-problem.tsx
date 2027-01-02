import { runnerFileProblems, type RunnerFileProblem } from "@octave/contracts";
import { Button } from "../ui/button.tsx";

/** Takes the place of what a runner did not show. The agent can change anything there, so each of them is worth another try. */
export function RunnerProblem({ problem, onRetry }: { problem: RunnerFileProblem; onRetry: () => void }) {
  return <Retry text={runnerFileProblems[problem]} onRetry={onRetry} />;
}

export function Retry({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="runner-problem" role="alert">
      <span>{text}</span>
      <Button className="outline" type="button" onClick={onRetry}>Try again</Button>
    </div>
  );
}
