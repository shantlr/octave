import { useWorkspaceFields } from "../workspace.ts";
import { useRuns, useEntryOrder } from "../conversation/selectors.ts";
import { isLive, type AgentDefault, type Discussion, type KnowledgeItem, type KnowledgePreview, type NamedKnowledge, type PastKnowledge, type PlannedKnowledge, type Run } from "@octave/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { Button } from "../ui/button.tsx";
import { RightPane } from "../right-pane.tsx";
import { Fold, KnowledgeEntry, type ItemActions } from "./knowledge-item.tsx";
import { useEdits, usePreview, type KnowledgeControl } from "./use-knowledge.ts";
import { KnowledgeNotice } from "./notice.tsx";
import { countUses, dayOf, newsOf, pastUses, renewed, whyNot, widerOf } from "./words.ts";

const paneWidths = { min: 280, max: 560, initial: 360 };

interface KnowledgePaneProps {
  discussion: Discussion;
  agent: AgentDefault;
  memoryVersion: number;
  control: KnowledgeControl;
  coreStopped: boolean;
  onShow: ItemActions["onShow"];
  onShowAll: ItemActions["onShowAll"];
}

/** What the agent is told besides the message. Looking at it uses no agent. */
export function KnowledgePane({ discussion, agent, memoryVersion, control, coreStopped, onShow, onShowAll }: KnowledgePaneProps) {
  const workspace = useWorkspaceFields(({ projects, comments, codeComments, decisions }) => ({ projects, comments, codeComments, decisions }));
  const { id } = discussion;
  const [tab, setTab] = useState<"next" | "not">("next");
  const { preview, problem, reload } = usePreview({ discussion, workspace, agent, memoryVersion, disabled: coreStopped });
  const { notice, dismiss, isSaving, save, request, undo } = useEdits({ discussionId: id, preview, projects: workspace.projects, reload });
  const actions: ItemActions = {
    discussionId: id,
    projects: workspace.projects,
    disabled: coreStopped || isSaving,
    correction: control.correctionOf(id),
    onCorrection: (correction) => control.setCorrection(id, correction),
    save,
    request,
    onShow,
    onShowAll,
  };

  return (
    <RightPane className="knowledge" label="Knowledge" resizeLabel="Resize Knowledge" initialWidth={control.paneWidth ?? paneWidths.initial} limits={paneWidths} onWidth={control.savePaneWidth} onClose={() => control.toggle(id)}>
      <header>
        <h2>Knowledge</h2>
        <button type="button" className="quiet" aria-label="Close Knowledge" title="Close (Esc)" onClick={() => control.toggle(id)}>
          <Icon name="close" />
        </button>
      </header>
      <div className="viewports" role="group" aria-label="What to show">
        <button type="button" aria-pressed={tab === "next"} onClick={() => setTab("next")}>
          For the next reply
        </button>
        <button type="button" aria-pressed={tab === "not"} onClick={() => setTab("not")}>
          Not sent
        </button>
      </div>
      <div className="knowledge-body">
        {problem && (
          <p role="alert">
            {problem !== "failed" && problem.reason === "decisions-too-long"
              ? `Decisions take ${problem.characters.toLocaleString("en")} of ${problem.limit.toLocaleString("en")} characters, so a new agent session cannot start. Shorten or withdraw some in Handoff.`
              : "The knowledge could not be read. Close this and try again."}
          </p>
        )}
        {!problem && preview && tab === "next" && <Next preview={preview} discussionId={id} memoryVersion={memoryVersion} actions={actions} />}
        {!problem && preview && tab === "not" && <NotSent preview={preview} actions={actions} />}
      </div>
      {notice && <KnowledgeNotice key={notice.text + String(undo !== undefined)} text={notice.text} isProblem={notice.isProblem} onUndo={undo} onGone={dismiss} disabled={actions.disabled} />}
    </RightPane>
  );
}

const exception = "Something narrower on this topic holds here instead, where the two disagree.";

function Next({ preview, discussionId, memoryVersion, actions }: { preview: KnowledgePreview; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const { used, topics, requestedIds, session, context, before, after, limit } = preview;
  const runs = useRuns(discussionId);
  const isWorking = runs.some(({ status }) => isLive(status));
  const requested = new Set(requestedIds);
  const list = (entries: readonly PlannedKnowledge[], noteOf: (entry: PlannedKnowledge) => string | undefined = () => undefined) => (
    <ul>
      {entries.map((entry) => {
        const { item, use, matches, hasException, part } = entry;
        const why = [item.kind === "problem" && item.state === "active" && openProblem(item), matches && matches.length > 0 && `Matches ${matches.join(", ")}`, noteOf(entry), widerOf(item), newsOf[use], hasException && exception];
        return <KnowledgeEntry key={item.id} item={item} notes={why} isRule={part === "rule"} isRequested={requested.has(item.id)} actions={actions} />;
      })}
    </ul>
  );
  const rules = used.filter(({ part }) => part === "rule");
  const here = used.filter(({ part }) => part === "discussion");
  const named = new Set(topics.map(({ name }) => name));
  const asked = used.filter(({ part, topic }) => part === "topic" && !named.has(topic!));
  const rest = used.filter(({ part }) => part === "other");
  const [work, earlier] = [rest.filter(({ item, use }) => item.isEvidence && use !== "known"), rest.filter(({ item, use }) => !item.isEvidence || use === "known")];
  return (
    <>
      {isWorking ? <p className="lead">The agent is working. A message to it now brings no new knowledge. This applies from the next reply.</p> : session === "renewed" && <p className="lead">{renewed}</p>}
      {rules.length > 0 && (
        <section aria-label="Rules">
          <Fold title="Rules" count={countUses(rules)}>{list(rules)}</Fold>
        </section>
      )}
      {here.length > 0 && (
        <section aria-label="From this discussion">
          <Head title="From this discussion" count={countUses(here)} />
          {list(here, ({ item }) => item.topic)}
        </section>
      )}
      {topics.map((topic) => (
        <Topic key={topic.name} topic={topic} used={used.filter((entry) => entry.part === "topic" && entry.topic === topic.name)} list={list} actions={actions} />
      ))}
      {topics.length === 0 && <p className="lead nothing-named">Your message names no other topic, so nothing {used.every(({ use }) => use === "known") ? "new" : "else"} is sent.</p>}
      {asked.length > 0 && (
        <section aria-label="You asked for these">
          <Head title="You asked for these" count={asked.length} />
          {list(asked, ({ item }) => item.topic)}
        </section>
      )}
      {work.length > 0 && (
        <section aria-label="Earlier work">
          <Head title="Earlier work" count={work.length} />
          {list(work)}
        </section>
      )}
      {earlier.length > 0 && (
        <section aria-label="From earlier messages">
          <Fold title="From earlier messages" count={countUses(earlier)}>{list(earlier, ({ item }) => item.topic)}</Fold>
        </section>
      )}
      {(before !== "" || after !== "") && (
        <details>
          <summary>Exact text · {(before.length + after.length).toLocaleString("en")} characters</summary>
          <p>
            Knowledge takes {context.length.toLocaleString("en")} of {limit.toLocaleString("en")} characters.
          </p>
          {before !== "" && <pre aria-label="Before your message">{before}</pre>}
          <p className="message-place">Your message</p>
          {after !== "" && <pre aria-label="After your message">{after}</pre>}
        </details>
      )}
      <Past runs={runs} discussionId={discussionId} memoryVersion={memoryVersion} actions={actions} />
    </>
  );
}

const openProblem = ({ reportedAt }: KnowledgeItem) => `Open problem${reportedAt === undefined ? "" : ` from ${dayOf(reportedAt)}`}, may be solved by now`;

function Head({ title, count }: { title: string; count: ReactNode }) {
  return (
    <div className="knowledge-head">
      <h3>{title}</h3>
      <small>{count}</small>
    </div>
  );
}

function Topic({ topic: { name, total, more, isListed, isEarlier }, used, list, actions }: { topic: NamedKnowledge; used: readonly PlannedKnowledge[]; list: (entries: readonly PlannedKnowledge[]) => ReactNode; actions: ItemActions }) {
  const who = isEarlier ? "an earlier message" : "your message";
  return (
    <>
      <section aria-label={name}>
        <Head title={name} count={used.length > 0 ? `${used.length} of ${total} in full` : "list only"} />
        {used.length > 0 && <p className="why">{more.length > 0 ? `The best matches for ${who}, at most six.` : `Sent because ${who} names this topic.`}</p>}
        {used.length > 0 && list(used)}
      </section>
      {more.length > 0 && (
        <section aria-label={`Also decided about ${name}`}>
          <Head title={`Also decided about ${name}`} count={isListed && "already sent"} />
          <p className="why">The agent gets these titles and opens what it needs.</p>
          {more.map(({ title, items }) => (
            <div className="knowledge-part" key={title ?? ""}>
              <Fold title={title ?? "Somewhere else"} count={items.length} isPart>
                <ul>
                  {items.map((item) => (
                    <KnowledgeEntry key={item.id} item={item} notes={[item.kind === "problem" && openProblem(item)]} actions={actions} />
                  ))}
                </ul>
                <Button type="button" className="knowledge-link" disabled={actions.disabled} onClick={() => actions.request(items.map(({ id }) => id), true)}>
                  Send these in full
                </Button>
              </Fold>
            </div>
          ))}
        </section>
      )}
      <button type="button" className="knowledge-link" onClick={() => actions.onShowAll(name)}>
        Show all of {name}
      </button>
    </>
  );
}

function NotSent({ preview: { related, excluded }, actions }: { preview: KnowledgePreview; actions: ItemActions }) {
  if (related.length + excluded.length === 0) return <p className="lead">There is nothing else. Replaced and unsettled ideas will stand here.</p>;
  return (
    <>
      {excluded.length > 0 && (
        <section aria-label="Left out here">
          <Head title="Left out here" count={excluded.length} />
          <ul>
            {excluded.map((item) => (
              <KnowledgeEntry key={item.id} item={item} isExcluded actions={actions} />
            ))}
          </ul>
        </section>
      )}
      {related.length > 0 && (
        <section aria-label="Replaced or undecided">
          <Head title="Replaced or undecided" count={related.length} />
          <ul>
            {related.map((entry) => (
              <KnowledgeEntry key={entry.item.id} item={entry.item} notes={[whyNot(entry), entry.item.topic]} actions={actions} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const pastRuns = 10;

function Past({ runs, discussionId, memoryVersion, actions }: { runs: Run[]; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const entries = useEntryOrder(discussionId);
  if (runs.length === 0) return null;
  return (
    <section aria-label="Sent earlier">
      <h3>Sent earlier</h3>
      {runs
        .slice(-pastRuns)
        .toReversed()
        .map(({ id }) => (
          <PastRun key={id} runId={id} title={entries.find(({ runId, role }) => runId === id && role === "user")?.prompt?.trim().split("\n")[0] ?? "Message"} discussionId={discussionId} memoryVersion={memoryVersion} actions={actions} />
        ))}
    </section>
  );
}

function PastRun({ runId, title, discussionId, memoryVersion, actions }: { runId: string; title: string; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const [isOpen, setIsOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ version: number; past: PastKnowledge | "failed" }>();
  // Knowledge can change in the background. What someone has open stays open, and is read again.
  useEffect(() => {
    if (!isOpen) return;
    let isCurrent = true;
    const keep = (past: PastKnowledge | "failed") => isCurrent && setLoaded({ version: memoryVersion, past });
    void window.octave.memory.getPast(discussionId, runId).then(keep, () => keep("failed"));
    return () => {
      isCurrent = false;
    };
  }, [isOpen, memoryVersion, discussionId, runId]);
  // Something may have been taken back since, so an older answer is not shown again.
  const past = loaded?.version === memoryVersion ? loaded.past : undefined;
  return (
    <details onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary title={title}>{title}</summary>
      {past && (past === "failed" ? <p role="alert">This could not be read. Close it and try again.</p> : past.status === "rejected" ? <p>Octave kept no record for this message.</p> : <PastItems place={runId} past={past} actions={actions} />)}
    </details>
  );
}

function PastItems({ past: { used, goneCount, characters }, place, actions }: { place: string; past: Extract<PastKnowledge, { status: "loaded" }>; actions: ItemActions }) {
  return (
    <>
      {used.length + goneCount === 0 && <p>It went out without project knowledge.</p>}
      <ul>
        {used.map(({ item, use, isChangedSince }) => (
          <KnowledgeEntry key={item.id} item={item} place={place} notes={[pastUses[use], isChangedSince && "Changed since. This is how it reads now."]} actions={actions} />
        ))}
      </ul>
      {goneCount > 0 && <p>{goneCount === 1 ? "One more was taken back since." : `${goneCount} more were taken back since.`}</p>}
      {characters > 0 && <p>{characters.toLocaleString("en")} characters were added to the message.</p>}
    </>
  );
}
