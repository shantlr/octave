import { shortPath, type Editor, type FolderTarget, type OpenFolderProblem, type ProjectRepository } from "@octave/contracts";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useShortcuts } from "../ui/keys.ts";
import { lookForEditors, noEditor, openLabel, useEditors } from "./editors.ts";
import "./editors.css";

interface Problem {
  target: FolderTarget;
  editor: Editor;
  reason: OpenFolderProblem;
  message: string;
}

/** One for each place with actions. It stays there until the person dismisses it, clicks elsewhere or succeeds. */
export function useFolderOpener() {
  const [problem, setProblem] = useState<Problem>();
  const open = async (target: FolderTarget, editor: Editor) => {
    const result = await window.octave.editors.open(target, editor.id).catch(() => ({ status: "refused", reason: "editor-failed", message: "Nothing was opened. Try again." }) as const);
    if (result.status === "opened") return setProblem(undefined);
    setProblem({ target, editor, reason: result.reason, message: result.message });
    if (result.reason === "editor-missing") void lookForEditors();
  };
  return { problem, open: (target: FolderTarget, editor: Editor) => void open(target, editor), dismiss: () => setProblem(undefined) };
}
export type FolderOpener = ReturnType<typeof useFolderOpener>;

/** For the menu of a project. */
export function OpenRepositoryItems({ repositories, stopped, onOpen }: { repositories: ProjectRepository[]; stopped: boolean; onOpen: FolderOpener["open"] }) {
  const settings = useEditors((state) => state.settings);
  if (!settings) return null;
  const { current, installed, home } = settings;
  const label = openLabel(settings);
  const obstacle = repositories.length === 0 ? "Add a repository in Project settings first" : installed.length === 0 ? noEditor : stopped ? "Octave stopped working" : undefined;
  if (obstacle || !current) {
    return (
      <div className="open-group">
        {/* Not `disabled`, so the keyboard and a screen reader get to the reason as well. A click leaves the menu open. */}
        <button aria-disabled title={obstacle} onClick={(event) => event.stopPropagation()}>{label}</button>
      </div>
    );
  }
  const open = ({ id, projectId }: ProjectRepository) => onOpen({ type: "repository", projectId, repositoryId: id }, current);
  if (repositories.length === 1) {
    return (
      <div className="open-group">
        <button onClick={() => open(repositories[0]!)}>{label}</button>
      </div>
    );
  }
  return (
    <div className="open-group" role="group" aria-label={label}>
      <div className="group-title" aria-hidden>{label}</div>
      {repositories.map((repository) => (
        <button key={repository.id} onClick={() => open(repository)}>
          {repository.name}
          <small>{shortPath(repository.path, home)}</small>
        </button>
      ))}
    </div>
  );
}

interface FolderProblemProps {
  problem: Problem;
  opener: FolderOpener;
  /** Opens the setting. */
  onEditor: () => void;
  onProject?: () => void;
}

export function ProblemMessage({ problem: { target, editor, reason, message }, opener, onEditor, onProject }: FolderProblemProps) {
  const leave = (go: () => void) => () => {
    opener.dismiss();
    go();
  };
  return (
    <>
      {message}
      <div>
        {reason === "editor-missing" && <button onClick={leave(onEditor)}>Choose another editor</button>}
        {reason === "editor-failed" && <button onClick={() => opener.open(target, editor)}>Try again</button>}
        {reason === "folder-missing" && onProject && <button onClick={leave(onProject)}>Project settings</button>}
        <button onClick={opener.dismiss}>Dismiss</button>
      </div>
    </>
  );
}

/** Below the project in the sidebar. */
export function FolderProblem(props: FolderProblemProps) {
  const { dismiss } = props.opener;
  const box = useRef<HTMLDivElement>(null);
  useShortcuts(box, [{ key: "Escape", run: dismiss }]);
  // On the click and not on the press before it. The rows below move up when this goes, and the click would miss its row.
  const onClick = useEffectEvent((event: Event) => {
    if (!box.current?.contains(event.target as Node)) dismiss();
  });
  // Before the box is gone, to know whether the focus was in it.
  useLayoutEffect(() => {
    const element = box.current;
    const menu = element?.closest("section")?.querySelector<HTMLElement>(".project-heading [popovertarget]");
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      // Removing the focused button would leave the keyboard nowhere. A dialog or page that opens takes the focus by itself.
      if (element?.contains(document.activeElement)) menu?.focus();
    };
  }, []);
  return (
    <div ref={box} className="folder-problem" role="alert">
      <ProblemMessage {...props} />
    </div>
  );
}

