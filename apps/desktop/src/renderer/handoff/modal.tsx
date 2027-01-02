import type { BriefRevision, BriefType } from "@octave/contracts";
import { useId, type ReactNode, type RefObject } from "react";
import type { WorkspaceData } from "../workspace-state.ts";
import { Dialog, Icon } from "../controls.tsx";
import { StartedFrom } from "../implementation/started-from.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { Destination } from "./destination.tsx";
import { Settings } from "./settings.tsx";
import type { Launch } from "./use-launch.tsx";
import "./modal.css";

interface ModalProps {
  kind: BriefType;
  /** Beside the button that closes it. */
  tools?: ReactNode;
  isChanged?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** The one frame for handing off a brief, whatever kind it is. The brief scrolls, and everything around it stays in view. */
export function HandoffModal({ kind, tools, isChanged = false, onClose, children }: ModalProps) {
  const isExperiment = kind === "experiment";
  return (
    <Dialog label="Handoff" className="handoff-modal" isChanged={isChanged} onClose={onClose} pickers>
      <header>
        <strong>Handoff</strong>
        <span className="kind"><Icon name={isExperiment ? "experiment" : "implementation"} small />{isExperiment ? "Experiment" : "Implementation"}</span>
        {tools}
      </header>
      {children}
    </Dialog>
  );
}

export const BriefTitle = ({ title, ready }: { title: string; ready: BriefRevision | undefined }) => (
  <div className="brief-title"><h1>{title}</h1>{ready && <small>Ready {ready.number}</small>}</div>
);

/** The settings of the agent, in one line with the main button. */
export function RunBar({ workspace, launch, onModel, children }: { workspace: WorkspaceData; launch: Launch; onModel?: (selection: NonNullable<Launch["selection"]>) => void; children: ReactNode }) {
  return (
    <div className="bar">
      <Settings catalog={workspace.catalog} pins={workspace.pinnedModels} agent={launch.selection} isMissing={launch.isMissing.model} disabled={launch.locked}
        choose={(selection) => {
          launch.select(selection);
          onModel?.(selection);
        }}
        auto={launch.isAuto} permissions={launch.setAuto}>{launch.runner.picker}</Settings>
      {children}
    </div>
  );
}

interface StartProps {
  workspace: WorkspaceData;
  launch: Launch;
  kind: BriefType;
  title: string;
  /** The approved version, while it is exactly what is on screen. */
  ready: BriefRevision | undefined;
  /** There are mockups, and none of them goes along. */
  isBriefOnly: boolean;
  /** Why the brief itself cannot start yet. `text` is missing where a notice above says it. */
  blocked?: { text?: string; noticeId?: string } | undefined;
  button?: RefObject<HTMLButtonElement | null>;
  onStart: () => Promise<void>;
}

/** Everything below the brief and its mockups: what was started from it, where it goes, and the start. `notice` stands right above the last line. */
export function StartArea({ notice, ...props }: StartProps & { notice?: ReactNode }) {
  const { workspace, launch, kind, title, ready, isBriefOnly, blocked, button, onStart } = props;
  const reasonId = useId();
  // A version that was started before says so, so nobody starts it twice without knowing.
  const earlier = ready && !launch.isStarting ? workspace.implementations.filter(({ scope }) => scope.type === "brief" && scope.revisionId === ready.id) : [];
  const isExperiment = kind === "experiment";
  // One thing at a time, in the order of the modal.
  const required = blocked ? blocked.text ?? "" : launch.missing;
  const reason = launch.isStarting ? "" : required || (launch.failure ? "" : launch.checking);
  const failure = launch.isStarting || required ? "" : launch.failure;
  return (
    <>
      {earlier.length > 0 && <StartedFrom implementations={earlier} workspace={workspace} onOpen={launch.onOpen} />}
      <Destination launch={launch} />
      {notice}
      <footer>
        <p id={reasonId} className="problem" role="status">{reason}</p>
        <p className="problem" role="alert">{failure}</p>
        <RunBar workspace={workspace} launch={launch}>
          <SubmitButton ref={button} title={`${isExperiment ? "Start experiment" : "Implement"} “${title}”`} aria-describedby={blocked?.noticeId ?? (reason ? reasonId : undefined)} disabled={!!blocked || !launch.canStart} isWorking={launch.isStarting} workingText="Starting" onClick={onStart}>
            {isBriefOnly ? "Start with brief only" : !ready ? "Approve & start" : isExperiment ? "Start experiment" : "Start implementation"}
          </SubmitButton>
        </RunBar>
      </footer>
    </>
  );
}
