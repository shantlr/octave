import { useId, useState } from "react";
import { OpenBriefs } from "./brief/open-briefs.tsx";
import { openBriefs } from "./brief/progress.ts";
import { planBulkClose, type BulkClosePlan } from "./bulk-close.ts";
import { Checkbox, Dialog } from "./controls.tsx";
import { sessionStatus } from "./session-status.ts";
import { ariaKeys, label, send } from "./shortcuts.ts";
import { useWorkspaceStore } from "./workspace.ts";

const sessions = (count: number) => count === 1 ? "session" : "sessions";

export function BulkCloseDialog({ selected, stopped, onCancel, onConfirm }: {
  selected: ReadonlySet<string>;
  stopped: boolean;
  onCancel: () => void;
  onConfirm: (plan: BulkClosePlan) => void;
}) {
  const status = useWorkspaceStore(sessionStatus);
  const { busy, statuses } = status;
  // A child that stops running while the dialog is open waits for the person to include it.
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => {
    const everything = new Set(status.workspace?.discussions.map(({ id }) => id));
    return planBulkClose(status, selected, everything).included;
  });
  const [reviewing, setReviewing] = useState(false);
  const groupsId = useId();
  const plan = planBulkClose(status, selected, checked);
  const { idle, included, total } = plan;
  const disabled = stopped || !total;
  const confirm = () => {
    if (!disabled) onConfirm(plan);
  };
  const { workspace } = status;
  const unfinished = plan.families.flatMap(({ session }) => openBriefs(workspace, session.id));
  const isPartial = included.size > 0 && included.size < idle.length;
  const running = plan.runningSessions.length + plan.runningChildren.length;

  return (
    <Dialog label="Close selected sessions" className="session-close bulk-close" onClose={onCancel} shortcuts={[{ ...send, editing: true, run: confirm }]}>
      <h2>Close {plan.selectedCount} selected {sessions(plan.selectedCount)}?</h2>
      {running > 0 && (
        <p>
          {running} running {!plan.runningSessions.length && "child "}{sessions(running)} will stay open.
          {plan.keepsFamilies && " Children of a running session stay open too."}
        </p>
      )}
      <OpenBriefs titles={unfinished} />
      {idle.length > 0 && <>
        <div className="bulk-children">
          <label>
            <Checkbox
              indeterminate={isPartial}
              checked={included.size === idle.length}
              onChange={event => setChecked(new Set(event.target.checked ? idle.map(({ id }) => id) : []))}
            />
            {isPartial ? `Include ${included.size} of ${idle.length} children` : `Include ${idle.length} child ${sessions(idle.length)}`}
          </label>
          <button className="bulk-review" aria-expanded={reviewing} aria-controls={groupsId} onClick={() => setReviewing(!reviewing)}>
            {reviewing ? "Hide" : "Review"} <span aria-hidden="true">{reviewing ? "▴" : "▾"}</span>
          </button>
        </div>
        <div id={groupsId} className="bulk-groups" hidden={!reviewing}>
          {plan.families.filter(({ children }) => children.length).map(({ session, children }) => (
            <section key={session.id} aria-label={session.title}>
              <h3>{session.title}</h3>
              {children.map(({ id, title }) => (
                <label key={id}>
                  <Checkbox disabled={busy.has(id)} checked={included.has(id)} onChange={event => {
                    const next = new Set(checked);
                    if (event.target.checked) next.add(id);
                    else next.delete(id);
                    setChecked(next);
                  }} />
                  <span>{title}</span>
                  <small>{statuses.get(id)}</small>
                </label>
              ))}
            </section>
          ))}
        </div>
      </>}
      <footer>
        <button className="quiet" ref={button => { if (button) button.autofocus = true; }} onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={disabled} title={label(send)} aria-keyshortcuts={ariaKeys(send)} onClick={confirm}>Close {total} {sessions(total)}</button>
      </footer>
    </Dialog>
  );
}
