import type { Discussion } from "@octave/contracts";
import { useEffect } from "react";
import { ariaKeys, expandKey, isMac, label } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { useWorkspaceStore } from "../workspace.ts";
import type { StudioControl } from "./use-studio.ts";

/** How a button shows the key. An implementation does not have it. */
export function useExpandKey(discussionId: string) {
  const hasKey = useWorkspaceStore((state) => !state.workspace!.implementations.some((item) => item.discussionId === discussionId));
  return hasKey ? { hint: ` (${label(expandKey)})`, keys: ariaKeys(expandKey) } : { hint: "", keys: undefined };
}

/** Belongs to the conversation, so that the key also works while the Studio is closed. */
export function useExpandShortcut(discussion: Discussion, control: StudioControl, isOn: boolean) {
  useShortcuts("workspace", isOn ? [{ ...expandKey, editing: true, run: () => control.toggleWide(discussion.id) }] : []);
  // The page of a mockup keeps its keys to itself. From here on it is a key like any other, so an open dialog still goes first.
  useEffect(() => window.octave.onPageExpand(() => {
    const page = document.activeElement;
    if (page instanceof HTMLIFrameElement) page.dispatchEvent(new KeyboardEvent("keydown", { key: expandKey.key, shiftKey: true, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
  }), []);
}
