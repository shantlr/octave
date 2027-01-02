import { briefSections, type Brief, type BriefDraft, type BriefSection, type SuggestionChoice } from "@octave/contracts";
import { SuggestionSources, type ShowMessage } from "./evidence.tsx";
import { addItems, isSameText, newItems, openSections, replaceItems } from "./merge.ts";
import { describeOmitted, sectionNames } from "./words.ts";

/** What a section was before a choice, as long as this window is open. */
export interface Before {
  brief: Brief;
  after: string;
}

interface SuggestionsPanelProps {
  brief: Brief;
  draft: BriefDraft;
  before: Partial<Record<BriefSection, Before>>;
  onChoose: (section: BriefSection, choice: SuggestionChoice, brief: Brief) => void;
  onUndo: (section: BriefSection) => void;
  onAddAll: () => void;
  onShow: ShowMessage;
}

const outcomes: Record<SuggestionChoice, string> = { kept: "Kept yours", added: "Added", replaced: "Replaced" };

export function SuggestionsPanel({ brief, draft, before, onChoose, onUndo, onAddAll, onShow }: SuggestionsPanelProps) {
  const proposal = draft.proposal!;
  const sections = briefSections.filter((section) => proposal[section].length > 0);
  const open = openSections(brief, draft);
  const missing = describeOmitted(draft.input);
  return (
    <>
      <div className="brief-panel-scroll" tabIndex={0} role="group" aria-label="Suggestions">
        {sections.length === 0 && <p className="none">The agent found nothing to suggest.</p>}
        {missing.map((note) => (
          <p key={note} className="none">
            {note}
          </p>
        ))}
        {draft.droppedItems > 0 && <p className="none">{draft.droppedItems === 1 ? "1 suggestion was" : `${draft.droppedItems} suggestions were`} dropped, because the source does not exist.</p>}
        {sections.map((section) => {
          const items = proposal[section];
          const choice = draft.choices[section];
          const fresh = newItems(brief, section, items);
          const isEmpty = brief[section].trim() === "";
          const added = addItems(brief, section, items);
          const replaced = replaceItems(brief, section, items);
          const canUndo = choice === "kept" || (choice !== undefined && before[section] !== undefined && isSameText(section, before[section].after, brief[section]));
          return (
            <section key={section} className="brief-suggestion" aria-label={`Suggestion for ${sectionNames[section]}`}>
              <h4>{sectionNames[section]}</h4>
              <ul>
                {items.map((item) => (
                  <li key={item.text}>
                    <p>{item.text}</p>
                    <div className="brief-item-notes">
                      {!choice && !fresh.includes(item) && <small>Already in your brief</small>}
                      {isOnlyFromAgent(item.references, draft) && <small className="brief-tentative">Only the agent said this</small>}
                      <SuggestionSources references={item.references} input={draft.input} onShow={onShow} />
                    </div>
                  </li>
                ))}
              </ul>
              <div className="brief-suggestion-actions">
                {choice ? (
                  <>
                    <span>{outcomes[choice]}</span>
                    {canUndo && (
                      <button type="button" className="quiet" onClick={() => onUndo(section)}>
                        Undo
                      </button>
                    )}
                  </>
                ) : fresh.length === 0 ? (
                  <span>Nothing new</span>
                ) : (
                  <>
                    <span>{!added ? "Too long to add." : !isEmpty && !isSameText(section, brief[section], draft.base[section]) ? "You changed this section after the draft started." : ""}</span>
                    <button type="button" className="quiet" onClick={() => onChoose(section, "kept", brief)}>
                      {isEmpty ? "Leave empty" : "Keep mine"}
                    </button>
                    {!isEmpty && replaced && (
                      <button type="button" className="quiet" onClick={() => onChoose(section, "replaced", replaced)}>
                        Replace mine
                      </button>
                    )}
                    {added && (
                      <button type="button" className="outline" onClick={() => onChoose(section, "added", added)}>
                        Add
                      </button>
                    )}
                  </>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <footer>
        <span>{open.length > 0 ? "Adding keeps everything you wrote." : sections.length > 0 ? "All decided." : ""}</span>
        <button type="button" className="primary" disabled={open.length === 0} onClick={onAddAll}>
          Add all
        </button>
      </footer>
    </>
  );
}

/** A proposal of the agent that nobody confirmed is easy to take for something settled. */
function isOnlyFromAgent(references: { kind: string; id: string }[], { input }: BriefDraft) {
  return references.every(({ kind, id }) => kind === "message" && input.sources.some((source) => source.kind === "message" && source.id === id && source.role === "agent"));
}
