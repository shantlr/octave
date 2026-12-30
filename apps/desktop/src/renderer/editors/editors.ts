import type { EditorId, EditorSettings } from "@octave/contracts";
import { useEffect } from "react";
import { create } from "zustand";

/** `undefined` until the first look, and `null` where Octave cannot open editors. Every menu and button reads it here, so a new choice shows everywhere at once. */
export const useEditors = create<{ settings: EditorSettings | null | undefined }>(() => ({ settings: undefined }));

let latest = 0;
/** An answer from before a later request can miss what has changed since. */
async function take(work: () => Promise<EditorSettings | null>) {
  const request = ++latest;
  const settings = await work();
  if (request === latest) useEditors.setState({ settings });
}

export const lookForEditors = () => take(() => window.octave.editors.look()).catch(() => {});
export const chooseEditor = (id: EditorId) => take(() => window.octave.editors.choose(id));

/** Editors come and go while the person is in another app. */
export function useEditorLooks() {
  useEffect(() => {
    void lookForEditors();
    const look = () => void lookForEditors();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);
}

export const noEditor = "No supported editor is installed";
/** The words on every action. Without an editor, there is none to name. */
export const openLabel = ({ current }: EditorSettings) => `Open in ${current?.name ?? "an editor"}`;
export const isMissing = ({ current, installed }: EditorSettings) => current !== null && !installed.some(({ id }) => id === current.id);
