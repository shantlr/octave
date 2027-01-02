import type { DesignRevision } from "@octave/contracts";
import { Dialog, Icon } from "../../controls.tsx";
import type { Designs } from "../studio-state.ts";

/** In how many flows a screen stands. */
const sharedText = (count: number) => (count > 1 ? " · Shared" : "");

/** What Handoff takes along, before anyone goes there. */
export function HandoffPreview({ designs, onOpen, onClose }: { designs: Designs; onOpen: (revision: DesignRevision) => void; onClose: () => void }) {
  const [count, all, context] = [designs.approved.length, designs.proposals.length, designs.screens.length - designs.proposals.length];
  const flows = designs.flows.map(({ name, steps }) => ({ name, steps: steps.filter(({ isContext }) => !isContext) })).filter(({ steps }) => steps.length > 0);
  const shares = Map.groupBy(flows.flatMap(({ steps }) => steps), ({ id }) => id);
  return (
    <Dialog label="Handoff preview" className="handoff-preview" onClose={onClose}>
      <header><strong>Handoff preview</strong></header>
      {all === 0 ? <p>Nothing goes to Handoff. These screens only show how the flow works.</p> : <p>
        {count} of {all} {all === 1 ? "screen" : "screens"} included.{flows.length > 1 && " Shared screens count once."}
        {count < all && " You can continue with missing steps. Only approved mockups will be attached."}
      </p>}
      {all > 0 && context > 0 && <p>{context} context {context === 1 ? "screen stays" : "screens stay"} on the map.</p>}
      {flows.map(({ name, steps }) => (
        <section key={name} aria-label={name}>
          <h3>{name}</h3>
          <ol>
            {steps.map(({ id, root, approved }, index) => (
              <li key={id}>
                <i>{index + 1}</i>
                <strong>{root.title}</strong>
                {approved ? (
                  <button type="button" className="outline" onClick={() => onOpen(approved)}>
                    <Icon name="check" small /> {designs.label(approved)}{sharedText(shares.get(id)!.length)} ↗
                  </button>
                ) : <small>No approved mockup</small>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </Dialog>
  );
}
