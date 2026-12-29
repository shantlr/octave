import { fitSettings, startSettings, type DesignRevision, type TweakAction, type TweakCommit, type TweakPart, type TweakSettings } from "@octave/contracts";
import { useRef, useState } from "react";

/** What the person tried on one part. Only sending tells the agent about it. */
interface Draft {
  settings?: TweakSettings;
  sending?: TweakAction;
  problem?: string;
  /** The page and the settings that went out with the last "Rethink". Any change makes another one worthwhile. */
  rethought?: string;
}

/** One part as the palette shows it. */
export interface TweakView {
  part: TweakPart;
  settings: TweakSettings;
  isCommitted: boolean;
  isRethought: boolean;
  sending: TweakAction | undefined;
  problem: string;
}

/** Where the person put the palette, as a distance from the corner of the preview. Whatever does not fit ends at the edge. */
export interface PalettePlace {
  x: number;
  y: number;
}

/** Undefined once it was sent, and otherwise why not. */
type Send = (revision: DesignRevision, label: string, action: TweakAction, part: TweakPart, settings: TweakSettings) => Promise<string | undefined>;

const keyOf = (revisionId: string, partId: string) => `${revisionId} ${partId}`;
const markOf = ({ studio }: DesignRevision, settings: TweakSettings) => JSON.stringify([studio?.digest, settings]);

/** Adjustments of mockups. They outlive the pane, another revision and a changed page, and stay in the window until they are sent. */
export function useTweaks(commits: TweakCommit[] | undefined, send: Send) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  // Two clicks can come before anything is drawn again.
  const latest = useRef(drafts);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [original, setOriginal] = useState<string>();
  const [isHidden, setIsHidden] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  /** Changes with every move of the pointer, so it is not part of the state. It starts at the lower right. */
  const place = useRef<PalettePlace>({ x: Infinity, y: Infinity });
  const scroll = useRef(0);
  const launcher = useRef<HTMLButtonElement>(null);

  const change = (key: string, next: Draft) => {
    latest.current = { ...latest.current, [key]: { ...latest.current[key], ...next } };
    setDrafts(latest.current);
  };

  const viewOf = (revision: DesignRevision, part: TweakPart): TweakView => {
    const draft = latest.current[keyOf(revision.id, part.id)] ?? {};
    const commit = commits?.find((item) => item.revisionId === revision.id && item.part === part.id);
    const settings = fitSettings(part, commit?.settings ?? draft.settings);
    return { part, settings, isCommitted: commit !== undefined, isRethought: draft.rethought === markOf(revision, settings), sending: draft.sending, problem: draft.problem ?? "" };
  };
  const isOpen = ({ isCommitted, sending }: TweakView) => !isCommitted && sending === undefined;

  return {
    views: (revision: DesignRevision) => (revision.tweaks ?? []).map((part) => viewOf(revision, part)),
    set: (revision: DesignRevision, part: TweakPart, next: (settings: TweakSettings) => TweakSettings) => {
      const view = viewOf(revision, part);
      if (isOpen(view)) change(keyOf(revision.id, part.id), { settings: next(view.settings), problem: "" });
    },
    /** Only what is not settled goes back. */
    reset: (revision: DesignRevision) => {
      for (const part of revision.tweaks ?? []) {
        if (isOpen(viewOf(revision, part))) change(keyOf(revision.id, part.id), { settings: startSettings(part), problem: "", rethought: "" });
      }
      setOriginal(undefined);
    },
    send: (revision: DesignRevision, label: string, action: TweakAction, part: TweakPart) => {
      const view = viewOf(revision, part);
      if (!isOpen(view) || (action === "rethink" && view.isRethought)) return;
      const key = keyOf(revision.id, part.id);
      change(key, { settings: view.settings, sending: action, problem: "" });
      // One after the other. The first can start the run that the second has to join.
      queue.current = queue.current.then(async () => {
        const problem = await send(revision, label, action, part, view.settings).catch(() => "Not sent. Try again.");
        const { sending: _, ...rest } = latest.current[key]!;
        latest.current = { ...latest.current, [key]: { ...rest, problem: problem ?? "", ...(problem === undefined && action === "rethink" && { rethought: markOf(revision, view.settings) }) } };
        setDrafts(latest.current);
      });
    },
    isOriginal: (revision: DesignRevision) => original === revision.id,
    showOriginal: (revision: DesignRevision, isOn: boolean) => setOriginal(isOn ? revision.id : undefined),
    isHidden,
    setHidden: setIsHidden,
    isCollapsed,
    setCollapsed: setIsCollapsed,
    launcher,
    place,
    scroll,
  };
}

export type TweaksControl = ReturnType<typeof useTweaks>;
