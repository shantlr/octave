import type { AgentCatalog, AgentDefault, AgentSelection, ModelRef } from "@octave/contracts";
import { useEffect, useRef, type ReactNode } from "react";
import { explainNoAgents } from "./agent-choice.tsx";
import { defaultName, withModel } from "./model-options.ts";
import { ModelPicker, type OtherChoice } from "./model-picker.tsx";
import { ThinkingLevel } from "./thinking-level.tsx";

interface ModelChoiceProps {
  label: string;
  catalog: AgentCatalog;
  pins: ModelRef[];
  value: AgentDefault;
  /** What applies without a choice. Left out where there is no project to follow. */
  projectDefault?: AgentDefault;
  /** Only in a dialog with `pickers`. */
  shortcuts?: boolean;
  isMissing?: boolean;
  disabled?: boolean;
  /** Below the models. */
  children?: ReactNode;
  /** `null` follows the project. */
  onChange: (agent: AgentDefault) => void;
}

/** The model and its thinking level in a row of buttons. */
export function ModelChoice({ label, catalog, pins, value, projectDefault, shortcuts = false, isMissing = false, disabled = false, children, onChange }: ModelChoiceProps) {
  const inUse = value ?? projectDefault ?? null;
  return (
    <>
      <ModelPicker
        label={label}
        catalog={catalog}
        pins={pins}
        value={value}
        {...(projectDefault !== undefined && {
          others: [{
            name: `Project default · ${defaultName(catalog, projectDefault) ?? "Not set"}`,
            agent: projectDefault,
            isChosen: value === null && projectDefault !== null,
            disabled: projectDefault === null,
            onChoose: () => onChange(null),
          }],
        })}
        shortcut={shortcuts}
        isMissing={isMissing}
        disabled={disabled}
        onChange={(model) => onChange(withModel(catalog, model, inUse?.thinkingId ?? null))}
      >
        {children}
      </ModelPicker>
      {/* A level of its own makes the choice explicit. */}
      {inUse && <ThinkingLevel compact shortcut={shortcuts} catalog={catalog} agent={inUse} disabled={disabled} onChange={(thinkingId) => onChange({ ...inUse, thinkingId })} />}
    </>
  );
}

interface ModelFieldsProps {
  label: string;
  hint?: string;
  catalog: AgentCatalog;
  pins: ModelRef[];
  value: AgentDefault;
  others?: OtherChoice[];
  none?: string;
  disabled?: boolean;
  /** Rows below, such as where the agent runs. */
  children?: ReactNode;
  onChange: (agent: AgentSelection) => void;
}

/** The same as rows of a form. */
export function ModelFields({ label, hint, catalog, pins, value, others, none, disabled = false, children, onChange }: ModelFieldsProps) {
  const control = useRef<HTMLDivElement>(null);
  const noAgents = explainNoAgents(catalog);
  // The row says what is ready before its list is opened.
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);
  return (
    <div className="model-fields">
      <div className="field">
        <span onClick={() => control.current!.querySelector("button")!.focus()}>
          {label}{hint && <small>{hint}</small>}
        </span>
        <div ref={control} className="model-control">
          <ModelPicker
            variant="field"
            label={label}
            catalog={catalog}
            pins={pins}
            value={value}
            {...(others && { others })}
            {...(none !== undefined && { none })}
            disabled={disabled}
            onChange={(model) => onChange(withModel(catalog, model, value?.thinkingId ?? null))}
          />
        </div>
      </div>
      {noAgents && <p className="no-agents" role="status">{noAgents}</p>}
      {value && <ThinkingLevel catalog={catalog} agent={value} disabled={disabled} onChange={(thinkingId) => onChange({ ...value, thinkingId })} />}
      {children}
    </div>
  );
}
