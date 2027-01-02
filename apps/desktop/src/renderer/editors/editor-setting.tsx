import { isEditorId } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Select } from "../select.tsx";
import { chooseEditor, isMissing, lookForEditors, noEditor, openLabel, useEditors } from "./editors.ts";
import "./editors.css";

/** In Settings, for all projects. */
export function EditorSetting() {
  const settings = useEditors((state) => state.settings);
  const [error, setError] = useState("");
  // Somebody who sees that an editor is missing installs it in another app, and then comes back to this page.
  useEffect(() => {
    const look = () => void lookForEditors();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);
  if (!settings) return null;

  const { current, installed } = settings;
  const missing = isMissing(settings) ? current : null;
  const options = [
    ...installed.map(({ id, name }) => ({ value: id, label: name })),
    // Says what is chosen, and cannot be chosen again.
    ...(missing ? [{ value: missing.id, label: `${missing.name} (not installed)`, disabled: true }] : []),
  ];
  const isEmpty = installed.length === 0;
  const hint = isEmpty ? `${noEditor}, such as VS Code, Cursor or Zed.` : missing ? `${missing.name} is not installed any more. Choose another editor.` : `Project menus and implementations show “${openLabel(settings)}”.`;
  const choose = (id: string) => {
    if (!isEditorId(id)) return;
    setError("");
    chooseEditor(id).catch(() => setError("Could not save the editor. Try again."));
  };
  return (
    <div className="editor-setting">
      <Select label="Open folders in" hint={hint} value={current?.id ?? ""} options={options.length ? options : [{ value: "", label: "No editor" }]} disabled={isEmpty} reportsSame onChange={choose} />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
