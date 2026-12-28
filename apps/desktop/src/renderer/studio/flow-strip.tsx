import { Select } from "../select.tsx";
import type { ScreenProps } from "./studio-parts.tsx";

export function FlowStrip({ designs, discussionId, control, disabled, focus }: ScreenProps & { focus: string | undefined }) {
  const multiple = designs.flows.length > 1;
  return (
    <section className="studio-flows" aria-label="Screen order">
      {multiple && <button className="quiet" aria-pressed={!focus} onClick={() => control.focusFlow(discussionId)}>All flows</button>}
      {designs.flows.map(({ name, steps }) => (
        <div key={name}>
          {multiple ? <button className="quiet" aria-pressed={focus === name} onClick={() => control.focusFlow(discussionId, name)}>{name}</button> : <strong>{name}</strong>}
          {(!focus || focus === name) && <div className="flow-steps">
            {steps.map(({ id, current, options, action, change, approved }, i) => (
              <div className="flow-step" key={id}>
                <div>
                  <button className="quiet" aria-label={`Move ${designs.label(current)} earlier`} disabled={disabled || !i} onClick={() => void control.organize(current, "earlier", name)}>‹</button>
                  <button className="quiet flow-title" onClick={() => control.open(current)}>{designs.label(current)} · {current.title}</button>
                  <button className="quiet" aria-label={`Move ${designs.label(current)} later`} disabled={disabled || i === steps.length - 1} onClick={() => void control.organize(current, "later", name)}>›</button>
                  <small>{approved ? "✓ " + designs.label(approved) + " approved" : "Not approved"}</small>
                  {options.length > 1 && <Select label={`Try a version of ${current.title} in flow`} compact={{ text: "Try another" }} value={current.id} disabled={disabled}
                    options={options.map(page => ({ value: page.id, label: `${designs.label(page)} · ${page.title}` }))}
                    onChange={value => void control.organize(designs.find(value)!, "try")} />}
                </div>
                {i < steps.length - 1 && <div className="flow-transition"><strong>{action} →</strong>{change}</div>}
              </div>
            ))}
          </div>}
        </div>
      ))}
    </section>
  );
}
