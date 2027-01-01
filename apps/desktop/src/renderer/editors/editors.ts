import type { EditorId, EditorSettings } from "@octave/contracts";
import { create } from "zustand";

/** Nobody looks before something that opens an editor is on the screen. `undefined` until then, and `null` where Octave cannot open editors. Every menu and button reads it here, so a new choice shows everywhere at once. */
export const useEditors = create<{ settings: EditorSettings | null | undefined }>(() => ({ settings: undefined }));

let latest = 0;
/** An answer from before a later request can miss what has changed since. */
async function take(work: () => Promise<EditorSettings | null>) {
  const request = ++latest;
  const settings = await work();
  if (request === latest) useEditors.setState({ settings });
}

/** Editors come and go while the person is in another app, so whatever offers one looks when it appears or is about to be used. */
export const lookForEditors = () => take(() => window.octave.editors.look()).catch(() => {});
export const chooseEditor = (id: EditorId) => take(() => window.octave.editors.choose(id));

export const noEditor = "No supported editor is installed";
/** The words on every action. Without an editor, there is none to name. */
export const openLabel = ({ current }: EditorSettings) => `Open in ${current?.name ?? "an editor"}`;
export const isMissing = ({ current, installed }: EditorSettings) => current !== null && !installed.some(({ id }) => id === current.id);
