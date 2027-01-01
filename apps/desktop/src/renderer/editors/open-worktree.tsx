import type { Implementation } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { Popover } from "../ui/popover.tsx";
import { lookForEditors, noEditor, openLabel, useEditors } from "./editors.ts";
import { ProblemMessage, useFolderOpener } from "./open-folder.tsx";
import "./editors.css";

/** Undefined when there is a worktree. One that is missing by accident is only found on a click. */
export function explainNoWorktree({ status, branch, issue, completion }: Implementation) {
  if (completion?.cleanup.state === "removed") return "The worktree was removed after the merge";
  if (completion?.cleanup.state === "pending" && !completion.cleanup.issue) return "The worktree is being removed";
  if (issue?.code === "removed" || issue?.code === "discarded") return "The worktree was removed";
  if (status === "preparing") return "The worktree is still being prepared";
  return branch === null ? "There is no worktree yet" : undefined;
}

/** In the header of an implementation, before the buttons of its panes. It leaves Octave, so it looks lighter than they do. */
export function OpenWorktree({ implementation, stopped, onEditor }: { implementation: Implementation; stopped: boolean; onEditor: () => void }) {
  const settings = useEditors((state) => state.settings);
  const opener = useFolderOpener();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const { problem, dismiss } = opener;
  // Its buttons stay until the message is closed. The browser gives the focus back only when it is still inside.
  const [shown, setShown] = useState(problem);
  if (problem && problem !== shown) setShown(problem);
  useLayoutEffect(() => {
    if (!problem) popover.current?.hidePopover();
    else if (!popover.current?.matches(":popover-open")) popover.current?.showPopover({ source: button.current! });
  }, [problem]);
  useEffect(() => void lookForEditors(), []);
  if (!settings) return null;

  const { current, installed } = settings;
  const obstacle = installed.length === 0 ? noEditor : stopped ? "Octave stopped working" : explainNoWorktree(implementation);
  const { discussionId, repositoryId } = implementation;
  const label = openLabel(settings);
  const name = label.replace("Open", "Open worktree");
  return (
    <div className="worktree-action">
      {/* Not `disabled`, so the keyboard gets to the reason as well. */}
      <button
        ref={button}
        type="button"
        className="outline header-action open-code"
        aria-label={name}
        aria-description={obstacle}
        aria-disabled={obstacle !== undefined || undefined}
        data-tip={obstacle ?? name}
        data-always-tip
        onPointerEnter={() => void lookForEditors()}
        onClick={() => {
          if (obstacle === noEditor) void lookForEditors();
          if (!obstacle && current) opener.open({ type: "worktree", discussionId, repositoryId }, current);
        }}
      >
        <Icon name="leave" />
        <span>{label}</span>
      </button>
      <span className="rule" />
      <Popover ref={popover} className="popover worktree-problem" role="alert" onToggle={({ newState }) => newState === "closed" && dismiss()}>
        {shown && <ProblemMessage problem={shown} opener={opener} onEditor={onEditor} />}
      </Popover>
    </div>
  );
}
