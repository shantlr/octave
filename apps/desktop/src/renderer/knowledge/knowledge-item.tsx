import { maxKnowledgeLength, type KnowledgeEdit, type KnowledgeItem, type MemoryResults, type Project } from "@octave/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Menu } from "../controls.tsx";
import { isSendShortcut, sendKey } from "../shortcuts.ts";
import type { Correction } from "./use-knowledge.ts";
import { kindOf, scopeOf } from "./words.ts";

export interface ItemActions {
  discussionId: string;
  projects: Project[];
  disabled: boolean;
  correction: Correction | undefined;
  onCorrection: (correction: Correction | undefined) => void;
  save: (item: KnowledgeItem, edit: KnowledgeEdit, revision?: number) => Promise<boolean>;
  onShow: (place: { discussionId: string; entryId: string }, excerpt: string) => void;
}

/** One statement, where it holds, and what can be done about it. */
export function KnowledgeEntry({ item, status, note, isExcluded = false, place = "now", actions }: { item: KnowledgeItem; status: string; note?: ReactNode; isExcluded?: boolean; place?: string; actions: ItemActions }) {
  const { projects, disabled, correction, onCorrection, save } = actions;
  const { label, target } = scopeOf(item, projects);
  const card = useRef<HTMLLIElement>(null);
  const [isSourceShown, setIsSourceShown] = useState(false);
  const isCorrecting = correction?.id === item.id && correction.place === place;
  /** The field that had the focus goes away. */
  const leave = () => {
    onCorrection(undefined);
    card.current?.querySelector<HTMLElement>(".entry-menu")?.focus();
  };

  return (
    <li ref={card} className="knowledge-entry" aria-label={item.text}>
      <div className="line">
        <small>
          {kindOf(item)} · {label} · {item.topic}
        </small>
        <Menu label={`Actions for ${item.topic}`} className="quiet entry-menu" icon={<Icon name="more" />}>
          <button disabled={disabled} onClick={() => void save(item, { action: isExcluded ? "include" : "exclude" })}>
            {isExcluded ? "Use here again" : "Exclude here"}
          </button>
          {!isExcluded && !item.isEvidence && (
            <button disabled={disabled} onClick={() => onCorrection({ place, id: item.id, revision: item.revision, text: item.text })}>
              Correct for {target}…
            </button>
          )}
          {/* Approvals and Git say this, so there is nothing to correct in words. */}
          {!item.isEvidence && (
            <button disabled={disabled} onClick={() => void save(item, { action: "undo" })}>
              Undo last change for {target}
            </button>
          )}
        </Menu>
      </div>
      {isCorrecting ? <CorrectionForm item={item} correction={correction} actions={actions} onLeave={leave} /> : <p>{item.text}</p>}
      <div className="line">
        <small>{status}</small>
        {item.hasSource && (
          <button type="button" className="quiet" aria-expanded={isSourceShown} disabled={disabled} onClick={() => setIsSourceShown(!isSourceShown)}>
            {isSourceShown ? "Hide source" : "Source"}
          </button>
        )}
      </div>
      {note && <small className="exception">{note}</small>}
      {isSourceShown && item.hasSource && <Source key={item.revision} item={item} actions={actions} />}
    </li>
  );
}

function CorrectionForm({ item, correction, actions: { projects, disabled, onCorrection, save }, onLeave }: { item: KnowledgeItem; correction: Correction; actions: ItemActions; onLeave: () => void }) {
  const text = correction.text.trim();
  const canSave = !disabled && text !== "" && text !== item.text;
  const submit = async () => {
    // The words stay when this fails, now against the version that is on screen.
    if (!canSave) return;
    if (await save(item, { action: "correct", text }, correction.revision)) onLeave();
    else onCorrection({ ...correction, revision: item.revision });
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <textarea
        autoFocus
        aria-label="Correction"
        maxLength={maxKnowledgeLength}
        rows={3}
        value={correction.text}
        onChange={({ target }) => onCorrection({ ...correction, text: target.value })}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onLeave();
          }
          if (!isSendShortcut(event)) return;
          event.preventDefault();
          if (!event.repeat) void submit();
        }}
      />
      <small>{scopeOf(item, projects).reach}</small>
      <div className="line">
        <button type="button" className="quiet" onClick={onLeave}>
          Cancel
        </button>
        <button className="primary" disabled={!canSave}>
          Save <kbd>{sendKey}</kbd>
        </button>
      </div>
    </form>
  );
}

/** Asked for when it is opened, so what may be seen is checked at that moment. */
function Source({ item: { id, revision }, actions: { discussionId, onShow } }: { item: KnowledgeItem; actions: ItemActions }) {
  const [source, setSource] = useState<MemoryResults["memory.source"]>();
  useEffect(() => {
    let isCurrent = true;
    const hidden = { status: "rejected", reason: "hidden" } as const;
    void window.octave.memory.getSource(discussionId, { id, revision }).then((result) => isCurrent && setSource(result), () => isCurrent && setSource(hidden));
    return () => {
      isCurrent = false;
    };
  }, [discussionId, id, revision]);
  if (!source) return null;
  if (source.status !== "loaded") return <small>The source cannot be shown here.</small>;
  const { excerpt, place } = source;
  return (
    <div className="entry-source">
      <blockquote>{excerpt}</blockquote>
      {place && (
        <button type="button" className="quiet" onClick={() => onShow(place, excerpt)}>
          Go to the message
        </button>
      )}
    </div>
  );
}
