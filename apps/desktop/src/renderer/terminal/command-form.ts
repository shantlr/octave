import { defaultVariable, describeRun, type CommandDraft, type SavedCommand } from "@octave/contracts/terminal";
import type { CommandForm } from "./store.ts";

export const emptyForm: CommandForm = { name: "", command: "", env: [], portText: "", passes: true, variable: defaultVariable, mode: "default", busy: "ask" };

export function formOf(saved: SavedCommand | null): CommandForm {
  if (!saved) return emptyForm;
  const { name, command, env, port } = saved;
  return { ...emptyForm, name, command, env, ...(port && { portText: String(port.number), passes: port.passes, variable: port.variable, mode: port.mode, busy: port.busy }) };
}

export function draftOf({ name, command, env, portText, passes, variable, mode, busy }: CommandForm): CommandDraft {
  return {
    name: name.trim(),
    command: command.trim(),
    // A row that nothing was written in is no mistake.
    env: env.map((one) => ({ ...one, name: one.name.trim() })).filter((one) => one.name || one.value),
    port: portText === "" ? null : { number: Number(portText), passes, variable: variable.trim() || defaultVariable, mode, busy },
  };
}

/** What will run, for the preview. A free port is not known yet, so it is only an example. */
export function previewOf(form: CommandForm) {
  const draft = draftOf(form);
  return `$ ${describeRun({ ...draft, command: draft.command || "…", env: draft.env.filter(({ name }) => name) }, form.mode === "free" ? 51234 : form.portText)}`;
}

export const sameForm = (left: CommandForm, right: CommandForm) => JSON.stringify(draftOf(left)) === JSON.stringify(draftOf(right));
