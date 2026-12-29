import { commandProblem, defaultVariable, type TerminalVariable } from "@octave/contracts/terminal";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { Checkbox, Dialog, Icon } from "../controls.tsx";
import { send, sendKey } from "../shortcuts.ts";
import { draftOf, formOf, previewOf, sameForm } from "./command-form.ts";
import { CommandInput } from "./command-input.tsx";
import { parseEnvLines, titleOf } from "./env-file.ts";
import { closeEditor, keepDraft, loadCommands, useTerminalStore, type CommandForm, type EditedCommand } from "./store.ts";

/** Opens and closes smoothly. It keeps its content, so it can also close with it. */
function Fold({ isOpen, children }: { isOpen: boolean; children: ReactNode }) {
  return (
    <div className="command-fold" inert={!isOpen}>
      <div>{children}</div>
    </div>
  );
}

/** Adds or changes a saved command of a repository. */
export function CommandEditor({ place, repositoryName, saved }: EditedCommand) {
  const { repositoryId } = place;
  const [initial] = useState(() => formOf(saved));
  const [form, setForm] = useState<CommandForm>(() => (saved ? initial : (useTerminalStore.getState().drafts[repositoryId] ?? initial)));
  const [problem, setProblem] = useState("");
  /** What the last problem said, while it closes. */
  const [lastProblem, setLastProblem] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  /** The name that came from a script. One that the person wrote stays. */
  const given = useRef("");
  const isChanged = !sameForm(form, initial);

  useEffect(() => {
    if (!saved) keepDraft(repositoryId, sameForm(form, initial) ? undefined : form);
  }, [form, saved, repositoryId, initial]);
  useEffect(() => void loadCommands(place), [place]);

  const change = (next: Partial<CommandForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setProblem("");
  };
  const complain = (message: string) => {
    setProblem(message);
    setLastProblem(message);
  };
  const discard = () => {
    if (!saved) keepDraft(repositoryId, undefined);
    closeEditor();
  };
  const work = async (task: () => Promise<string | undefined>) => {
    if (isBusy) return;
    setIsBusy(true);
    const message = await task().catch(() => "That was not saved. Try again.");
    // The list can be opened right after this.
    if (message === undefined) await loadCommands(place);
    setIsBusy(false);
    if (message !== undefined) return complain(message);
    discard();
  };
  const save = () =>
    void work(async () => {
      const draft = draftOf(form);
      const wrong = commandProblem(draft);
      if (wrong) return wrong;
      const result = await window.octaveTerminal.saveCommand(place, saved?.id ?? null, draft);
      return result.status === "rejected" ? result.message : undefined;
    });
  const remove = () => void work(() => window.octaveTerminal.deleteCommand(place, saved!.id).then(() => undefined));

  const { passes, mode, busy, command } = form;
  const variable = `$${form.variable.trim() || defaultVariable}`;
  const title = saved ? "Edit command" : "Add command";
  return (
    <Dialog label={title} className="command-editor" isChanged={isChanged} onClose={closeEditor} shortcuts={[{ ...send, editing: true, run: save }]}>
      <h2>{title}</h2>
      <p className="lead">Saved for {repositoryName}, in all its discussions and implementations.</p>
      <CommandInput
        place={place}
        value={command}
        onChange={(next) => change({ command: next })}
        onScript={(next, script) => {
          const isOwn = form.name.trim() !== "" && form.name !== given.current;
          if (!isOwn) given.current = titleOf(script);
          change({ command: next, ...(!isOwn && { name: given.current }) });
        }}
      />
      <div className="pair">
        <label>
          Name
          <input placeholder="Dev server" value={form.name} onChange={({ target }) => change({ name: target.value })} />
        </label>
        <label>
          Default port
          <input inputMode="numeric" placeholder="None" value={form.portText} onChange={({ target }) => change({ portText: target.value.replaceAll(/\D/g, "").slice(0, 5) })} />
        </label>
      </div>
      <small className="hint">Only for a command that starts a server. Octave then shows a link to open it.</small>
      <Fold isOpen={form.portText !== ""}>
        <div className="port-box" role="group" aria-label="Port options">
          <div className="pass">
            <label className="check">
              <Checkbox checked={passes} onChange={({ target }) => change({ passes: target.checked })} />
              <span>
                Pass the port to the command
                <small>{passes ? "Turn this off for a command that always uses its own port." : "The command always uses its own port. Octave does not check whether it is free."}</small>
              </span>
            </label>
            <Fold isOpen={passes}>
              <label className="variable">
                Environment variable
                <input className="mono" placeholder={defaultVariable} spellCheck={false} value={form.variable} onChange={({ target }) => change({ variable: target.value })} />
              </label>
              <small>
                {command.includes(variable) ? (
                  <>
                    Octave sets it to the port, and your command uses it as <code>{variable}</code>.
                  </>
                ) : (
                  <>
                    Octave sets it to the port. If your program does not read it,{" "}
                    <button type="button" onClick={() => change({ command: `${command.trim()} --port ${variable}`.trim() })}>
                      add --port {variable}
                    </button>{" "}
                    to the command.
                  </>
                )}
              </small>
            </Fold>
          </div>
          <Fold isOpen={passes}>
            <Mode isChosen={mode === "default"} title="Use the default port" about="The same address every time." onChoose={() => change({ mode: "default" })}>
              <Fold isOpen={mode === "default"}>
                <div className="busy">
                  If it is in use
                  <Busy value={busy} onChange={(next) => change({ busy: next })} />
                  <small>{busy === "ask" ? "Octave shows what uses it. You can stop that program, or start on a free port." : "Starts on another port without asking."}</small>
                </div>
              </Fold>
            </Mode>
            <Mode isChosen={mode === "free"} title="Free port each time" about="Best when several implementations run the same server at once." onChoose={() => change({ mode: "free" })} />
          </Fold>
        </div>
      </Fold>
      <Variables env={form.env} onChange={(env) => change({ env })} />
      <div className="runs-as">
        <small>Runs as</small>
        <code>{previewOf(form)}</code>
      </div>
      <Fold isOpen={problem !== ""}>
        <p className="problem" role="alert">
          {problem || lastProblem}
        </p>
      </Fold>
      <footer>
        {saved && (
          <button type="button" className="quiet danger" disabled={isBusy} onClick={remove}>
            Delete
          </button>
        )}
        <span />
        <button type="button" className="quiet" onClick={discard}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={isBusy} onClick={save}>
          Save <kbd>{sendKey}</kbd>
        </button>
      </footer>
    </Dialog>
  );
}

function Mode({ isChosen, title, about, onChoose, children }: { isChosen: boolean; title: string; about: string; onChoose: () => void; children?: ReactNode }) {
  return (
    <div className="mode" data-chosen={isChosen || undefined}>
      <label>
        {/* The browser moves between the two with the arrow keys, because they have the same name. */}
        <input type="radio" name="terminal-port-mode" checked={isChosen} onChange={onChoose} />
        <span>
          {title}
          <small>{about}</small>
        </span>
      </label>
      {children}
    </div>
  );
}

function Busy({ value, onChange }: { value: "ask" | "free"; onChange: (value: "ask" | "free") => void }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label="If the port is in use" className="repository-choice">
      {([["ask", "Ask me"], ["free", "Use a free port"]] as const).map(([id, text]) => (
        <label key={id}>
          <input type="radio" name={name} checked={value === id} onChange={() => onChange(id)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

interface Row extends TerminalVariable {
  id: string;
  /** It folds away, and does not count any more. */
  isLeaving?: true;
}
const rowFrom = (variable: TerminalVariable): Row => ({ ...variable, id: crypto.randomUUID() });

function Variables({ env, onChange }: { env: readonly TerminalVariable[]; onChange: (env: TerminalVariable[]) => void }) {
  const [rows, setRows] = useState<readonly Row[]>(() => env.map(rowFrom));
  const list = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string>();
  const update = (next: readonly Row[]) => {
    setRows(next);
    onChange(next.filter(({ isLeaving }) => !isLeaving).map(({ name, value }) => ({ name, value })));
  };
  const edit = (id: string, part: Partial<TerminalVariable>) => update(rows.map((row) => (row.id === id ? { ...row, ...part } : row)));
  const add = () => {
    const row = rowFrom({ name: "", value: "" });
    setFocused(row.id);
    update([...rows, row]);
  };
  const remove = (id: string) => {
    update(rows.map((row) => (row.id === id ? { ...row, isLeaving: true } : row)));
    // The next frame has started the motion, or there is none.
    requestAnimationFrame(() => {
      const element = list.current?.querySelector(`[data-row="${id}"]`);
      void Promise.allSettled(element?.getAnimations().map(({ finished }) => finished) ?? []).then(() => setRows((current) => current.filter((row) => row.id !== id)));
    });
  };
  const paste = (event: ClipboardEvent, row: Row) => {
    const found = parseEnvLines(event.clipboardData.getData("text"));
    if (found.length === 0) return;
    event.preventDefault();
    const isEmpty = row.name === "" && row.value === "";
    update(rows.flatMap((other) => (other !== row ? [other] : [...(isEmpty ? [] : [row]), ...found.map(rowFrom)])));
  };
  return (
    <div className="env" role="group" aria-label="Environment variables">
      <b>Environment variables</b>
      <div ref={list}>
        {rows.map((row) => (
          <div key={row.id} data-row={row.id} className="command-fold variable-row" inert={row.isLeaving}>
            <div>
              <div className="variable-fields">
                <input className="mono" aria-label="Variable name" placeholder="NAME" spellCheck={false} autoFocus={row.id === focused} value={row.name} onChange={({ target }) => edit(row.id, { name: target.value })} onPaste={(event) => paste(event, row)} />
                <input className="mono" aria-label="Variable value" placeholder="value" spellCheck={false} value={row.value} onChange={({ target }) => edit(row.id, { value: target.value })} />
                <button type="button" className="quiet" aria-label={`Remove ${row.name || "variable"}`} title="Remove variable" onClick={() => remove(row.id)}>
                  <Icon name="close" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <button type="button" className="quiet add-variable" onClick={add}>
        + Add variable
      </button>
      <small>Kept on this computer and not in the repository. You can paste several lines from a .env file.</small>
    </div>
  );
}
