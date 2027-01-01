import type { KnowledgePlace, Project, ProjectKnowledge, ProjectKnowledgeEdit, ProjectKnowledgeResult, ProjectKnowledgeUndo, ProjectRecord } from "@octave/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, Menu } from "../controls.tsx";
import { ariaKeys, label } from "../shortcuts.ts";
import { Button } from "../ui/button.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { KnowledgeNotice } from "./notice.tsx";
import { Opal } from "../ui/opal.tsx";
import { StatementForm } from "./statement-form.tsx";
import { dayOf } from "./words.ts";
import "./knowledge-tab.css";

const find = { key: "f", mod: true };
const placeNames: Record<KnowledgePlace, string> = { rule: "Rules", work: "Current work", past: "Earlier decisions" };
/** From a bigger topic, agents get only the best matches. */
const mostInFull = 6;
/** While someone types, one question at the end is enough. */
const pause = 150;

interface KnowledgeTabProps {
  project: Project;
  /** Missing for the rules. */
  topic: string | undefined;
  onTopic: (topic: string | undefined) => void;
  memoryVersion: number;
  toolbar: HTMLElement | null;
  disabled: boolean;
}

interface Draft {
  /** Missing for a new rule. */
  record?: ProjectRecord;
  text: string;
}

/** What agents know about a project, by topic. The person can put a record elsewhere, correct it or take it away. */
export function KnowledgeTab({ project, topic, onTopic, memoryVersion, toolbar, disabled }: KnowledgeTabProps) {
  const [query, setQuery] = useState("");
  const [knowledge, setKnowledge] = useState<ProjectKnowledge | "failed">();
  const [draft, setDraft] = useState<Draft>();
  const [notice, setNotice] = useState<{ id: number; text: string; undo: ProjectKnowledgeUndo | null; isProblem: boolean }>();
  const [isSaving, setIsSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const lastQuery = useRef(query);

  useEffect(() => {
    let isCurrent = true;
    const load = () => window.octave.memory.project(project.id, topic ?? null, query).then((next) => isCurrent && setKnowledge(next), () => isCurrent && setKnowledge("failed"));
    const timer = setTimeout(() => void load(), lastQuery.current === query ? 0 : pause);
    lastQuery.current = query;
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [project.id, topic, query, memoryVersion]);

  const isIdle = draft === undefined;
  useShortcuts("workspace", [
    { ...find, editing: true, run: () => field.current?.select() },
    ...(query !== "" && isIdle ? [{ key: "Escape", editing: true, run: () => setQuery("") }] : []),
  ]);

  const say = (text: string, undo: ProjectKnowledgeUndo | null = null, isProblem = false) => setNotice((last) => ({ id: (last?.id ?? 0) + 1, text, undo, isProblem }));
  const change = async (text: string, work: () => Promise<ProjectKnowledgeResult>) => {
    setIsSaving(true);
    const result = await work().catch(() => undefined);
    setIsSaving(false);
    if (result?.status === "accepted") {
      say(text, result.undo);
      return true;
    }
    say(result?.reason === "stale" ? "It changed in the meantime. This is how it is now, so please look again." : "The change was not saved. Try again.", null, true);
    return false;
  };
  const edit = (record: ProjectRecord, action: ProjectKnowledgeEdit, text: string) => change(text, () => window.octave.memory.editProject(project.id, { id: record.id, revision: record.revision }, action));
  const pick = (next: string | undefined) => {
    setDraft(undefined);
    onTopic(next);
    detail.current?.scrollTo(0, 0);
  };

  const cannotSave = disabled || isSaving;
  const form = ({ record, text }: Draft) => {
    const words = text.trim();
    const save = async () => {
      const isDone = record ? await edit(record, { action: "correct", text: words }, "Corrected.") : await change("Rule added.", () => window.octave.memory.addRule(project.id, words));
      if (isDone) setDraft(undefined);
    };
    return (
      <StatementForm
        label={record ? "Correction" : "New rule"}
        {...(!record && { placeholder: "What should every agent know?" })}
        text={text}
        reach={record ? `Changes it for ${record.isEverywhere ? "all projects" : project.name}` : `Goes to every new session in ${project.name}`}
        action={record ? "Save" : "Add"}
        canSave={!cannotSave && words !== "" && words !== record?.text}
        onText={(next) => setDraft({ ...(record && { record }), text: next })}
        onSave={save}
        onLeave={() => {
          setDraft(undefined);
          const opener = record ? `[data-record="${CSS.escape(record.id)}"] .entry-menu` : ".add-rule";
          requestAnimationFrame(() => detail.current?.querySelector<HTMLElement>(opener)?.focus());
        }}
      />
    );
  };
  const list = (records: readonly ProjectRecord[]) => (
    <ul className="record-list">
      {records.map((record) => (
        <li key={record.id} data-record={record.id} aria-label={record.text}>
          {draft?.record?.id === record.id ? (
            form(draft)
          ) : (
            <Record
              record={record}
              projectId={project.id}
              disabled={cannotSave}
              onMove={(to) => edit(record, { action: "move", to }, `Moved to ${placeNames[to]}. Octave won't move it again.`).then((isDone) => isDone && onTopic(to === "rule" ? undefined : record.topic))}
              onCorrect={() => setDraft({ record, text: record.text })}
              onRemove={() => edit(record, { action: "withdraw" }, "Removed. Agents no longer get it.")}
            />
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="knowledge-tab">
      <Opal waiting={knowledge === undefined} label="Loading project knowledge" />
      {toolbar &&
        createPortal(
          <label className="knowledge-find">
            <input ref={field} type="search" placeholder="Search knowledge" aria-label="Search knowledge" aria-keyshortcuts={ariaKeys(find)} value={query} onChange={({ target }) => setQuery(target.value)} />
            <kbd>{label(find)}</kbd>
          </label>,
          toolbar,
        )}
      {knowledge === "failed" ? (
        <p className="knowledge-none" role="alert">
          Could not load project knowledge.
        </p>
      ) : (
        knowledge && (
          <>
            <Topics knowledge={knowledge} isSearching={query.trim() !== ""} onPick={pick} />
            <div className="topic-detail" ref={detail}>
              <div>
                {knowledge.records.length === 0 && query.trim() !== "" ? (
                  <p className="knowledge-none">Nothing matches “{query.trim()}”.</p>
                ) : knowledge.topic === null ? (
                  <>
                    <h2>
                      Rules <small>{knowledge.ruleCount}</small>
                    </h2>
                    <p className="lead">Every new agent session gets these. Octave adds one when something you say holds beyond a single feature.</p>
                    {knowledge.records.length > 0 && list(knowledge.records)}
                    {draft && !draft.record
                      ? form(draft)
                      : query === "" && (
                          <button type="button" className="add-rule" disabled={disabled} onClick={() => setDraft({ text: "" })}>
                            <Icon name="plus" small /> Add rule
                          </button>
                        )}
                  </>
                ) : (
                  <TopicRecords name={knowledge.topic} records={knowledge.records} list={list} />
                )}
              </div>
            </div>
          </>
        )
      )}
      {notice && (
        <KnowledgeNotice
          key={notice.id}
          text={notice.text}
          isProblem={notice.isProblem}
          onUndo={notice.undo ? () => change("Undone.", () => window.octave.memory.editProject(project.id, notice.undo!.ref, notice.undo!.edit)) : undefined}
          onGone={() => setNotice(undefined)}
          disabled={cannotSave}
        />
      )}
    </div>
  );
}

function Topics({ knowledge: { ruleCount, topics, topic }, isSearching, onPick }: { knowledge: ProjectKnowledge; isSearching: boolean; onPick: (topic: string | undefined) => void }) {
  const pick = (name: string | undefined, count: number) => (
    <button type="button" key={name ?? ""} aria-current={(name ?? null) === topic ? "true" : undefined} onClick={() => onPick(name)}>
      <span>{name ?? "Rules"}</span>
      <small>{count}</small>
    </button>
  );
  const [current, earlier] = [topics.filter(({ isCurrent }) => isCurrent), topics.filter(({ isCurrent }) => !isCurrent)];
  return (
    <nav className="topic-list" aria-label="Topics">
      {(ruleCount > 0 || !isSearching) && pick(undefined, ruleCount)}
      {current.length > 0 && <h3>In current work</h3>}
      {current.map(({ name, count }) => pick(name, count))}
      {earlier.length > 0 && <h3>Only earlier decisions</h3>}
      {earlier.map(({ name, count }) => pick(name, count))}
    </nav>
  );
}

const count = (number: number, one: string, many: string) => (number === 0 ? "" : number === 1 ? `this ${one}` : `these ${number} ${many}`);

function TopicRecords({ name, records, list }: { name: string; records: readonly ProjectRecord[]; list: (records: readonly ProjectRecord[]) => ReactNode }) {
  const isOver = ({ group }: ProjectRecord) => group === "dropped" || group === "replaced";
  // A problem is still there, whatever became of the work around it.
  const problems = records.filter(({ isProblem, group }) => isProblem && group !== "replaced");
  const decisions = records.filter((record) => !problems.includes(record));
  const of = (group: ProjectRecord["group"]) => decisions.filter((record) => record.group === group);
  const sent = decisions.filter((record) => !isOver(record)).length;
  const what = [count(sent, "decision", "decisions"), count(problems.length, "open problem", "open problems")].filter(Boolean).join(" and ");
  const section = (title: string, own: readonly ProjectRecord[], lead?: string) =>
    own.length > 0 && (
      <section aria-label={title}>
        <h3>
          {title} <small>{own.length}</small>
        </h3>
        {lead && <p className="lead">{lead}</p>}
        {list(own)}
      </section>
    );
  return (
    <>
      <h2>{name}</h2>
      <p className="lead">
        {sent + problems.length > mostInFull ? "When you name this topic, agents get the six records that fit your message best, and the titles of the rest." : what === "" ? "Agents get nothing on this topic." : `When you name this topic, agents get ${what} in full.`}
      </p>
      {section("Current work", of("work"))}
      {section("Open problems", problems, "Nobody has said that these are solved, so agents are told to check first.")}
      {section("Earlier decisions", of("past"))}
      {section("Dropped", of("dropped"), "This work was dropped and never built, so agents don't get these.")}
      {section("Replaced", of("replaced"), "Agents don't get these.")}
    </>
  );
}

interface RecordProps {
  record: ProjectRecord;
  projectId: string;
  disabled: boolean;
  onMove: (to: KnowledgePlace) => Promise<unknown>;
  onCorrect: () => void;
  onRemove: () => Promise<unknown>;
}

function Record({ record, projectId, disabled, onMove, onCorrect, onRemove }: RecordProps) {
  const { id, revision, text, group, from, at, isProblem, isAutomatic, isMoved, isEverywhere, hasSource, replacement } = record;
  const [words, setWords] = useState<string>();
  const meta = [isEverywhere && "All projects", from, at !== null && dayOf(at), isAutomatic && "Added automatically", isMoved && "Moved by you"].filter(Boolean).join(" · ");
  const isOver = group === "replaced" || (group === "dropped" && !isProblem);
  // What holds in every project has no place in one of them.
  const places = isEverywhere || isProblem || group === "replaced" ? [] : (Object.keys(placeNames) as KnowledgePlace[]).filter((place) => place !== group);
  const show = async () => {
    if (words !== undefined) return setWords(undefined);
    const source = await window.octave.memory.getProjectSource(projectId, { id, revision }).catch(() => undefined);
    setWords(source?.status === "loaded" ? source.excerpt : "Your words cannot be shown here.");
  };
  return (
    <div className="record" data-over={isOver || undefined}>
      <div className="line">
        <p>{text}</p>
        {group !== "replaced" && (
          <Menu label={`Actions for: ${text}`} className="quiet entry-menu" icon={<Icon name="more" />}>
            {places.map((place) => (
              <Button key={place} disabled={disabled} onClick={() => onMove(place)}>
                Move to {placeNames[place]}
              </Button>
            ))}
            {places.length > 0 && <hr />}
            <button disabled={disabled} onClick={onCorrect}>
              Correct…
            </button>
            <Button disabled={disabled} onClick={onRemove}>
              Remove{isEverywhere && " from all projects"}
            </Button>
          </Menu>
        )}
      </div>
      {(meta !== "" || hasSource) && (
        <div className="record-meta">
          {meta !== "" && <span>{meta}</span>}
          {hasSource && (
            <Button type="button" aria-expanded={words !== undefined} onClick={show}>
              {words === undefined ? "Your words" : "Hide your words"}
            </Button>
          )}
        </div>
      )}
      {replacement !== null && group === "replaced" && <div className="record-meta">Replaced by: {replacement}</div>}
      {words !== undefined && <blockquote>{words}</blockquote>}
    </div>
  );
}
