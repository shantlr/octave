import { useState, type ReactNode } from "react";
import { Dialog, DialogPresence } from "../controls.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { CommandEditor } from "./command-editor.tsx";
import { answerPort, closeTab, dismissQuestion, keepTab, useTerminalEvents, useTerminalStore, type PortQuestion } from "./store.ts";
import type { TerminalTab } from "@octave/contracts/terminal";
import "./terminal.css";

/** Everything that the terminals ask, above whatever is on screen. Also listens to what runs, so there must be exactly one. */
export function TerminalDialogs() {
  useTerminalEvents();
  const edited = useTerminalStore((state) => state.edited);
  const question = useTerminalStore((state) => state.question);
  const closing = useTerminalStore((state) => state.closing);
  return (
    <>
      <Leaving value={edited}>{(value) => <CommandEditor {...value} />}</Leaving>
      <Leaving value={question}>{(value) => <PortDialog {...value} />}</Leaving>
      <Leaving value={closing}>{(value) => <CloseDialog {...value} />}</Leaving>
    </>
  );
}

/** Shows a dialog for as long as there is something to show, and until it has faded out. */
function Leaving<Value>({ value, children }: { value: Value | undefined; children: (value: Value) => ReactNode }) {
  const [last, setLast] = useState<Value>();
  if (value !== undefined && value !== last) setLast(value);
  const shown = value ?? last;
  if (shown === undefined) return null;
  return (
    <DialogPresence isLeaving={value === undefined} onGone={() => setLast(undefined)}>
      {children(shown)}
    </DialogPresence>
  );
}

/** A dialog gives the focus to the first button, unless one has this attribute. React's `autoFocus` sets none. */
const focusFirst = (button: HTMLButtonElement | null) => void button?.setAttribute("autofocus", "");

function PortDialog({ start, port, holder, problem, isBusy }: PortQuestion) {
  const { name } = start;
  return (
    <Dialog label={`Port ${port} is in use`} className="port-dialog" onClose={dismissQuestion}>
      <h2>Port {port} is in use</h2>
      <div className="holder">
        <span>{holder.name}</span>
        <small>{holder.place}</small>
      </div>
      <p>{holder.isOurs ? `Stop it there and start “${name}” here, or start on another port.` : `Octave can end this program and start “${name}”. Anything it has not saved is lost.`}</p>
      {problem && <p role="alert">{problem}</p>}
      <footer>
        <button type="button" className="quiet" disabled={isBusy} onClick={dismissQuestion}>
          Cancel
        </button>
        <span />
        <button type="button" className="outline" ref={focusFirst} disabled={isBusy} onClick={() => void answerPort({ type: "free" })}>
          Use a free port
        </button>
        <SubmitButton type="button" disabled={isBusy} onClick={() => void answerPort({ type: "stop", holderId: holder.id })}>
          Stop it and start
        </SubmitButton>
      </footer>
    </Dialog>
  );
}

function CloseDialog({ tab, programs }: { tab: TerminalTab; programs: readonly string[] }) {
  return (
    <Dialog label={`Close ${tab.name}?`} className="port-dialog" onClose={keepTab}>
      <h2>Close {tab.name}?</h2>
      <div className="holder">
        <span>{programs.join(", ")}</span>
        <small>Still running in this shell</small>
      </div>
      <p>Closing the shell ends {programs.length === 1 ? "it" : "them"}.</p>
      <footer>
        <span />
        <button type="button" className="quiet" ref={focusFirst} onClick={keepTab}>
          Keep it open
        </button>
        <SubmitButton type="button" onClick={() => void closeTab(tab, true)}>
          Close shell
        </SubmitButton>
      </footer>
    </Dialog>
  );
}
