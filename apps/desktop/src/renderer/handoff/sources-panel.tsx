import { currentEvidence, type Brief, type DraftInput, type WorkspaceSnapshot } from "@octave/contracts";
import { EvidenceList, SourceText, type ShowMessage } from "./evidence.tsx";
import { describeInput, describeOmitted } from "./words.ts";

/** Exactly what goes out with the next draft. */
export function SourcesPanel({ input, brief, workspace, onShow }: { input: DraftInput | undefined; brief: Brief; workspace: WorkspaceSnapshot; onShow: ShowMessage }) {
  const evidence = currentEvidence(brief);
  return (
    <div className="brief-panel-scroll" tabIndex={0} role="group" aria-label="Sources">
      {evidence.length > 0 && (
        <>
          <h4>Behind your brief</h4>
          <EvidenceList evidence={evidence} workspace={workspace} onShow={onShow} />
        </>
      )}
      <h4>What the agent reads</h4>
      {input && (
        <>
          <p className="none">The next draft gets {describeInput(input)}. Live agents can also inspect attached repositories, search the web and consult research subagents. Suggestions must cite the selected records.</p>
          {describeOmitted(input).map((note) => (
            <p key={note} className="none">
              {note}
            </p>
          ))}
          <ul>
            {input.sources.map((source) => (
              <SourceText key={source.label} {...source} onShow={onShow} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
