import "./switch.css";

interface SwitchProps {
  id?: string;
  label: string;
  /** The ID of a text that says more. */
  describedBy?: string;
  isOn: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

/** On or off, and it holds at once. */
export function Switch({ id, label, describedBy, isOn, disabled, onToggle }: SwitchProps) {
  return <button id={id} type="button" role="switch" className="switch" aria-label={label} aria-describedby={describedBy} aria-checked={isOn} disabled={disabled} onClick={onToggle} />;
}
