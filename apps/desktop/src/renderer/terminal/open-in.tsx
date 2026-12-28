import { Popover } from "../ui/popover.tsx";
import type { Destination, DestinationId } from "@octave/contracts/terminal";
import { useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import "./bridge.ts";
import "./terminal.css";

/** One for each header. `anchor` goes on the element that the list opens under. */
export function useOpenIn() {
  const anchor = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [apps, setApps] = useState<Destination[]>([]);
  const [message, setMessage] = useState("");

  const open = async () => {
    const element = popover.current;
    const found = await window.octaveTerminal.listDestinations().catch(() => []);
    // The person can have gone to another discussion by now, whose list is another element.
    if (!element?.isConnected || popover.current !== element) return;
    // Drawn at once, or there would be nothing to give the focus to.
    flushSync(() => {
      setApps(found);
      setMessage(found.length === 0 ? "No app that can open this checkout was found." : "");
    });
    element.showPopover({ source: anchor.current! });
    element.querySelector("button")?.focus();
  };
  return { anchor, popover, apps, message, setMessage, open };
}

export type OpenInControl = ReturnType<typeof useOpenIn>;

/** For the overflow menu of the discussion. */
export function OpenInItem({ control, disabled = false }: { control: OpenInControl; disabled?: boolean }) {
  return (
    <button type="button" className="open-in-item" aria-keyshortcuts="O" disabled={disabled} onClick={() => void control.open()}>
      Open in… <kbd>O</kbd>
    </button>
  );
}

export function OpenInMenu({ discussionId, control: { popover, apps, message, setMessage } }: { discussionId: string; control: OpenInControl }) {
  const [isBusy, setIsBusy] = useState(false);
  const launch = async (destination: DestinationId) => {
    const element = popover.current;
    if (isBusy || !element) return;
    setIsBusy(true);
    setMessage("");
    const result = await window.octaveTerminal.openIn(discussionId, destination).catch(() => ({ status: "failed" as const, message: "Nothing was opened. Try again." }));
    // Its answer does not belong in the list of another discussion.
    if (popover.current !== element) return;
    setIsBusy(false);
    if (result.status === "opened") element.hidePopover();
    else setMessage(result.message);
  };
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    buttons.at((buttons.indexOf(document.activeElement as HTMLButtonElement) + step) % buttons.length)?.focus();
  };

  return (
    <Popover ref={popover} className="popover menu open-in" aria-label="Open in" role="group" aria-busy={isBusy} onKeyDown={move}>
      {apps.map(({ id, name }) => (
        <button key={id} type="button" onClick={() => void launch(id)}>
          {name}
        </button>
      ))}
      {message && <p role="alert">{message}</p>}
    </Popover>
  );
}
