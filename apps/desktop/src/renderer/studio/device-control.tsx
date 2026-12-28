import { isSamePhoneName, maxPhoneNameLength, maxPhoneSide, type PhoneSize } from "@octave/contracts";
import { useRef, useState } from "react";
import { Dialog, Icon, Menu } from "../controls.tsx";
import { ariaKeys, isMac, send } from "../shortcuts.ts";
import { useWorkspaceFields } from "../workspace.ts";
import { deviceGroups, savedDevice, type Device } from "./devices.ts";
import "./device.css";
import type { StudioControl } from "./use-studio.ts";

interface DeviceControlProps {
  discussionId: string;
  control: StudioControl;
  disabled: boolean;
}

/** Which phone the preview shows, and whether its frame is around it. */
export function DeviceControl({ discussionId, control, disabled }: DeviceControlProps) {
  const { phoneSizes } = useWorkspaceFields(({ phoneSizes }) => ({ phoneSizes }));
  const [isAdding, setIsAdding] = useState(false);
  const { device: current, hasFrame } = control.phone;
  const list = useRef<HTMLDivElement>(null);
  const choice = (device: Device) => (
    <button key={device.id} type="button" aria-pressed={device.id === current.id} title={device.name} onClick={() => control.setDevice(device)}>
      <span>{device.name}</span> <small>{device.width} × {device.height}</small>
    </button>
  );
  return (
    <>
      <div className="phone-tools" role="group" aria-label="Device and frame">
        <Menu label={`Device, ${current.name}`} className="outline" icon={<><b>{current.name}</b><Icon name="down" /></>}>
          <div ref={list} className="devices" tabIndex={-1}>
            {phoneSizes.length > 0 && (
              <div role="group" aria-label="Saved sizes">
                <p>Saved sizes <small>All projects</small></p>
                {phoneSizes.map((size) => {
                  const remove = `Remove ${size.name} from all projects`;
                  return (
                    <div key={size.id} className="saved-size">
                      {choice(savedDevice(size))}
                      <button type="button" aria-label={remove} title={remove} disabled={disabled} onClick={(event) => {
                        // The list stays open for the next one, and its focused button goes away.
                        event.stopPropagation();
                        list.current!.focus({ preventScroll: true });
                        void control.removePhoneSize(discussionId, size.id);
                      }}><Icon name="close" /></button>
                    </div>
                  );
                })}
              </div>
            )}
            {deviceGroups.map(({ name, devices }) => (
              <div key={name} role="group" aria-label={name}>
                <p>{name}</p>
                {devices.map(choice)}
              </div>
            ))}
            <button type="button" className="add-size" disabled={disabled} onClick={() => setIsAdding(true)}><Icon name="plus" /> Add custom size</button>
          </div>
        </Menu>
        <button type="button" className="outline" aria-label="Phone frame" title={hasFrame ? "Hide frame" : "Show frame"} aria-pressed={hasFrame} onClick={() => control.setHasFrame(!hasFrame)}>
          <Icon name="phone" />
        </button>
      </div>
      {isAdding && (
        <SizeDialog sizes={phoneSizes} disabled={disabled} onClose={() => setIsAdding(false)} onSaved={(size) => {
          control.setDevice(savedDevice(size));
          setIsAdding(false);
        }} />
      )}
    </>
  );
}

const nameTaken = "Choose a different name for this size.";
type Field = "name" | "width" | "height";

function SizeDialog({ sizes, disabled, onClose, onSaved }: { sizes: readonly PhoneSize[]; disabled: boolean; onClose: () => void; onSaved: (size: PhoneSize) => void }) {
  const [words, setWords] = useState<Record<Field, string>>({ name: "", width: "", height: "" });
  const [problem, setProblem] = useState<{ field?: Field; text: string }>();
  const [isSaving, setIsSaving] = useState(false);
  // The same for every try, so an answer that got lost cannot leave two sizes behind.
  const [id] = useState(() => `phone-size-${crypto.randomUUID()}`);
  const form = useRef<HTMLFormElement>(null);

  const refuse = (text: string, field?: Field) => {
    setProblem({ text, ...(field && { field }) });
    if (field) form.current!.querySelector<HTMLInputElement>(`[name="${field}"]`)!.focus();
  };
  const save = async () => {
    if (isSaving || disabled) return;
    const name = words.name.replace(/\s+/g, " ").trim();
    if (!name) return refuse("Enter a name.", "name");
    if (sizes.some((size) => size.id !== id && isSamePhoneName(size.name, name))) return refuse(nameTaken, "name");
    const [width, height] = [Number(words.width), Number(words.height)];
    for (const [field, side] of [["width", width], ["height", height]] as const) {
      if (!Number.isSafeInteger(side) || side < 1) return refuse("Use whole numbers greater than zero.", field);
      if (side > maxPhoneSide) return refuse(`Use at most ${maxPhoneSide.toLocaleString("en")} pixels.`, field);
    }
    const size = { id, name, width, height };
    setIsSaving(true);
    const result = await window.octave.designs.savePhoneSize(size).catch(() => undefined);
    setIsSaving(false);
    if (result?.status === "accepted") onSaved(size);
    else if (result) refuse(nameTaken, "name");
    else refuse("The size was not saved. Try again.");
  };
  const input = (field: Field) => ({
    name: field,
    value: words[field],
    readOnly: isSaving,
    "aria-invalid": problem?.field === field,
    onChange: ({ target }: { target: HTMLInputElement }) => setWords((last) => ({ ...last, [field]: target.value })),
  });

  return (
    <Dialog
      label="New custom size"
      className="size-dialog"
      isChanged={Object.values(words).some((text) => text !== "")}
      // While it is being saved, nobody could tell whether leaving still stops it.
      onClose={() => isSaving || onClose()}
      shortcuts={[{ ...send, editing: true, run: () => form.current!.requestSubmit() }]}
      allow={[]}
    >
      <form ref={form} noValidate onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}>
        <h2>New custom size</h2>
        <label>Name<input {...input("name")} autoFocus autoComplete="off" placeholder="My phone" maxLength={maxPhoneNameLength} /></label>
        <div className="sides">
          <label>Width (px)<input {...input("width")} type="number" min={1} max={maxPhoneSide} placeholder="390" /></label>
          <label>Height (px)<input {...input("height")} type="number" min={1} max={maxPhoneSide} placeholder="844" /></label>
        </div>
        {problem && <p role="alert">{problem.text}</p>}
        <p>Available in all projects.</p>
        <footer>
          <button type="button" className="outline" onClick={onClose} disabled={isSaving}>Cancel</button>
          <button className="primary" disabled={isSaving || disabled} aria-keyshortcuts={ariaKeys(send)}>Add &amp; apply <kbd aria-hidden>{isMac ? "⌘" : "Ctrl+"}↵</kbd></button>
        </footer>
      </form>
    </Dialog>
  );
}
