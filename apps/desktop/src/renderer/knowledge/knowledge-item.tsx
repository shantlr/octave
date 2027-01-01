import type { KnowledgeEdit, KnowledgeItem, MemoryResults, Project } from "@octave/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Menu } from "../controls.tsx";
import { Button } from "../ui/button.tsx";
import { StatementForm } from "./statement-form.tsx";
import type { Correction } from "./use-knowledge.ts";
import { scopeOf } from "./words.ts";

export interface ItemActions {
  discussionId: string;
  projects: Project[];
  disabled: boolean;
  correction: Correction | undefined;
  onCorrection: (correction: Correction | undefined) => void;
  save: (item: KnowledgeItem, edit: KnowledgeEdit, revision?: number) => Promise<boolean>;
  /** Asks for records in full, or takes that back. */
  request: (ids: string[], isWanted: boolean) => Promise<void>;
  onShow: (place: { discussionId: string; entryId: string }, excerpt: string) => void;
  /** Everything about a topic on the page of the project. Without one, the rules. */
  onShowAll: (topic?: string) => void;
}

interface KnowledgeEntryProps {
  item: KnowledgeItem;
  /** Why it is here. Empty parts are left out. */
  notes?: readonly (string | false | undefined)[];
  isExcluded?: boolean;
  isRule?: boolean;
  /** The person asked for it in full. */
  isRequested?: boolean;
  place?: string;
  actions: ItemActions;
}

/** One statement, why it is here, and what can be done about it. */
export function KnowledgeEntry({ item, notes = [], isExcluded = false, isRule = false, isRequested = false, place = "now", actions }: KnowledgeEntryProps) {
  const { projects, disabled, correction, onCorrection, save, request, onShowAll } = actions;
  const { target } = scopeOf(item, projects);
  const card = useRef<HTMLLIElement>(null);
  const [isSourceShown, setIsSourceShown] = useState(false);
  const isCorrecting = correction?.id === item.id && correction.place === place;
  const note = notes.filter(Boolean).join(" · ");
  /** The field that had the focus goes away. */
  const leave = () => {
    onCorrection(undefined);
    card.current?.querySelector<HTMLElement>(".entry-menu")?.focus();
  };

  return (
    <li ref={card} className="knowledge-entry" aria-label={item.text}>
      {isCorrecting ? (
        <CorrectionForm item={item} correction={correction} actions={actions} onLeave={leave} />
      ) : (
        <>
          <p>{item.text}</p>
          <Menu label={`Actions for: ${item.text}`} className="quiet entry-menu" icon={<Icon name="more" />}>
            <Button disabled={disabled} onClick={() => save(item, { action: isExcluded ? "include" : "exclude" })}>
              {isExcluded ? "Use here again" : "Leave out here"}
            </Button>
            {isRequested && (
              <Button disabled={disabled} onClick={() => request([item.id], false)}>
                Send only its title
              </Button>
            )}
            {!isExcluded && !item.isEvidence && (
              <button disabled={disabled} onClick={() => onCorrection({ place, id: item.id, revision: item.revision, text: item.text })}>
                Correct for {target}…
              </button>
            )}
            {/* Approvals and Git say this, so there is nothing to correct in words. */}
            {!item.isEvidence && (
              <Button disabled={disabled} onClick={() => save(item, { action: "undo" })}>
                Undo last change for {target}
              </Button>
            )}
            {item.hasSource && (
              <button disabled={disabled} onClick={() => setIsSourceShown(!isSourceShown)}>
                {/* Evidence comes from Git and approvals, and not from a person. */}
                {isSourceShown ? "Hide" : "Show"} {item.isEvidence ? "where it comes from" : "your words"}
              </button>
            )}
            {!item.isEvidence && <button onClick={() => onShowAll(isRule ? undefined : item.topic)}>{isRule ? "Show all rules" : `Show all of ${item.topic}`}</button>}
          </Menu>
        </>
      )}
      {note !== "" && <small>{note}</small>}
      {isSourceShown && item.hasSource && <Source key={item.revision} item={item} actions={actions} />}
    </li>
  );
}

function CorrectionForm({ item, correction, actions: { projects, disabled, onCorrection, save }, onLeave }: { item: KnowledgeItem; correction: Correction; actions: ItemActions; onLeave: () => void }) {
  const text = correction.text.trim();
  const submit = async () => {
    // The words stay when this fails, now against the version that is on screen.
    if (await save(item, { action: "correct", text }, correction.revision)) onLeave();
    else onCorrection({ ...correction, revision: item.revision });
  };
  return (
    <StatementForm
      label="Correction"
      text={correction.text}
      reach={scopeOf(item, projects).reach}
      action="Save"
      canSave={!disabled && text !== "" && text !== item.text}
      onText={(next) => onCorrection({ ...correction, text: next })}
      onSave={submit}
      onLeave={onLeave}
    />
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

/** A heading that opens and closes what is below it. */
export function Fold({ title, count, isPart = false, children }: { title: string; count: ReactNode; isPart?: boolean; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" className="knowledge-head" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <Icon name="disclosure" small />
        {isPart ? <span>{title}</span> : <h3>{title}</h3>}
        <small>{count}</small>
      </button>
      {isOpen && children}
    </>
  );
}
