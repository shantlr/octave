import { activeThread, type ProjectPlace, type WorkspaceData } from "./workspace-state.ts";
import { useProjectChanges } from "./project-changes.ts";
import { ProjectPage } from "./project-page.tsx";
import { NewProjectPage, useNewProject } from "./new-project-page.tsx";
import { newIdeaKey, settingsKey } from "./shortcuts.ts";
import { useShortcuts } from "./ui/keys.ts";
import { OpenSession } from "./markdown.tsx";
import { DiscussionPane } from "./discussion-pane.tsx";
import { resolveAgent, sidebarWidths, unlessOff, type AgentDefault, type InstanceSummary } from "@octave/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { explainRejection } from "./agent-choice.tsx";
import { sendDraft } from "./submissions.ts";
import { NewDiscussionDialog } from "./new-discussion.tsx";
import { Conversation } from "./conversation/conversation.tsx";
import { DialogPresence } from "./controls.tsx";
import { DecisionDialog, type DecisionDraft } from "./decision.tsx";
import { useEditorLooks } from "./editors/editors.ts";
import { Handoff } from "./handoff.tsx";
import "./ideas/ideas.css";
import { IdeasView } from "./ideas/ideas-view.tsx";
import { PassingNotice } from "./ideas/idea-notice.tsx";
import { QuickIdea } from "./ideas/quick-idea.tsx";
import { useIdeas } from "./ideas/use-ideas.ts";
import { LaunchDialog, type LaunchIntent } from "./implementation/launch-dialog.tsx";
import { TerminalDialogs } from "./terminal/terminal-dialogs.tsx";
import { useDiscussionPanes } from "./panes.ts";
import { useBrief } from "./brief/use-brief.ts";
import "./studio/studio.css";
import { useStudio } from "./studio/use-studio.ts";
import "./knowledge/knowledge.css";
import { useKnowledge } from "./knowledge/use-knowledge.ts";
import { useReplyKnowledge } from "./reply-sources/use-reply-knowledge.ts";
import { LinksDialog } from "./project-editor.tsx";
import "./review/associations.css";
import "./review/review.css";
import { Settings, type SettingsPage } from "./settings.tsx";
import { askBeforeClosing } from "./session-close.tsx";
import { UsageDashboard } from "./usage-dashboard.tsx";
import { Octies } from "./octies.tsx";
import { Sidebar } from "./sidebar.tsx";
import "./updates/updates.css";
import { useUpdateNotice } from "./updates/use-update-notice.ts";
import { updateHint } from "./updates/update-words.ts";
import { useUpdates } from "./updates/use-updates.ts";
import { useWorkspace, useWorkspaceStore } from "./workspace.ts";

/** One dialog at a time. */
type Panel =
  | { type: "discussion"; projectId: string }
  | { type: "settings"; page: SettingsPage }
  | { type: "links" }
  | { type: "idea"; projectId: string; discussionId: string | null }
  | { type: "handoff" | "records" }
  | { type: "launch"; intent: LaunchIntent }
  /** Opened from the handoff, and returns to it. */
  | { type: "decision"; decision: DecisionDraft };

interface OpenedPanel {
  id: string;
  panel: Panel;
  /** Still on screen, but only to fade out. */
  isLeaving: boolean;
}

/** The same type stays the same dialog, as when Settings turns a page. Any other takes its place. */
function replacePanel(opened: OpenedPanel[], next: Panel | undefined, id: string): OpenedPanel[] {
  if (next && opened.some(({ panel, isLeaving }) => !isLeaving && panel.type === next.type)) {
    return opened.map((entry) => (entry.isLeaving ? entry : { ...entry, panel: next }));
  }
  const leaving = opened.map((entry) => ({ ...entry, isLeaving: true }));
  return next ? [...leaving, { id, panel: next, isLeaving: false }] : leaving;
}

export function App() {
  const [state, dispatch] = useWorkspace();
  const [instance, setInstance] = useState<InstanceSummary>();
  const [usage, showUsage] = useState(false);
  const [octies, showOcties] = useState<{ source?: string; initialTab?:string; templateId?:string }>();
  const openOcties = (source?: string) => { showUsage(false); showOcties(source ? { source } : {}); };
  const setUsage = (value: boolean) => { showOcties(undefined); showUsage(value); };
  const [opened, setOpened] = useState<OpenedPanel[]>([]);
  const panel = opened.find(({ isLeaving }) => !isLeaving)?.panel;
  const [createdId, setCreatedId] = useState<string>();
  const [problem, setProblem] = useState("");
  /** Why the first prompt of a discussion is still a draft. */
  const [unsentPrompts, setUnsentPrompts] = useState<ReadonlyMap<string, { prompt: string; warning: string }>>(new Map());
  const { workspace, selectedId, ideasAt, newProjectVisit, coreStopped } = state;
  const detail = useWorkspaceStore(store => octies || usage || opened.length || state.projectAt || ideasAt || newProjectVisit !== undefined ? store.workspace : undefined);
  const isReady = instance !== undefined && (workspace !== undefined || coreStopped);

  useEffect(() => {
    void window.octave.getInstance().then(setInstance);
  }, []);

  useEditorLooks();

  // The window appears only after its first complete screen has been drawn. An error is a screen as well, but nobody can work there.
  const shows = !isReady ? undefined : workspace && !coreStopped ? "workspace" : "error";
  useEffect(() => {
    if (shows) void window.octave.reportReady(shows);
  }, [shows]);

  const openSettings = () => {
    const id = crypto.randomUUID();
    setOpened(current => replacePanel(current, { type: "settings", page: { section: "agents" } }, id));
  };
  useShortcuts("workspace", [{ ...settingsKey, editing: true, run: openSettings }]);
  // An open overlay blocks the key above, and macOS then offers the same key to the menu. It must not get past the overlay there.
  const openFromMenu = useEffectEvent(() => {
    if (!document.querySelector("dialog[open], :popover-open")) openSettings();
  });
  useEffect(() => window.octave.onOpenSettings(() => openFromMenu()), []);

  const setPanel = (next: Panel | undefined) => {
    const id = crypto.randomUUID();
    setOpened((current) => replacePanel(current, next, id));
  };
  const close = () => setPanel(undefined);
  const select = (discussionId: string) => {
    setUsage(false);
    setProblem("");
    dispatch({ type: "selected", discussionId });
  };
  const showNew = (discussionId: string) => {
    setCreatedId(discussionId);
    select(discussionId);
    close();
  };
  /** Reports what did not happen. The core has the last word, so nothing changes on screen before it agrees. */
  const attempt = async (work: () => Promise<{ status: string; reason?: string }>) => {
    const result = await work().catch(() => ({ status: "failed", reason: undefined }));
    const isDone = result.status === "accepted";
    setProblem(isDone ? "" : result.reason === "run-active" ? (useWorkspaceStore.getState().workspace?.implementations.some(({ discussionId, completion }) => discussionId === selectedId && completion) ? "The work is being merged or cleaned up. Wait a moment, then try again." : "The agent is still working. Stop it first.") : result.reason === "draft-active" ? "A brief is still being drafted. Stop it in Handoff before you close the discussion." : result.reason === "unknown-branch" ? "The branch for merges is not there any more. Choose another one." : "That change was not saved. Try again.");
    return isDone;
  };

  const openProject = (projectId: string, tab: ProjectPlace["tab"] = "Settings", topic?: string) => {
    setUsage(false);
    ideas.clearJump();
    setProblem("");
    dispatch({ type: "project-opened", place: { projectId, tab, ...(topic !== undefined && { topic }) } });
    close();
  };

  const openIdeas = (projectId: string, ideaId?: string) => {
    setUsage(false);
    setProblem("");
    ideas.clearJump();
    dispatch({ type: "ideas-opened", place: { projectId, ...(ideaId !== undefined && { ideaId }) } });
    close();
  };

  /** An idea can be in another project than the one on screen. */
  const openIdea = (ideaId: string) => {
    const idea = useWorkspaceStore.getState().workspace?.ideas.notes.find(({ id }) => id === ideaId);
    if (idea) openIdeas(idea.projectId, ideaId);
  };

  const openNewDiscussion = (projectId: string) => {
    setProblem("");
    setPanel({ type: "discussion", projectId });
  };
  const newDiscussion = async (projectId: string, prompt: string, agent: AgentDefault, explicit: boolean, runner: string) => {
    const { workspace: current, clearSubmitted, editDraft, holdDraft } = useWorkspaceStore.getState();
    const unused = current && runner === "local" ? await findUnused(current, projectId) : undefined;
    const discussionId = unused?.id ?? `discussion-${crypto.randomUUID()}`;
    if (!unused && !(await attempt(() => window.octave.createDiscussion(discussionId, projectId, undefined, undefined, runner)))) return false;
    if (explicit && agent && !(await attempt(() => window.octave.chooseAgent(discussionId, agent)))) return false;
    if (prompt) {
      // Moved first, because the core removes the draft together with accepting the message. Afterwards, a sent prompt could come back as a draft.
      const place = { type: "discussion", projectId } as const;
      const isSaved = await window.octave.prompts.move(place, discussionId, prompt).then(({ status }) => status === "saved", () => false);
      const result = agent && await sendDraft(discussionId, prompt, (id) =>
        window.octave.submitMessage(discussionId, id, prompt, agent, { text: prompt, commentIds: [] }),
      ).catch(() => undefined);
      if (result?.status !== "accepted") {
        // An unused discussion can be on screen already, with its empty draft.
        if (!isSaved) void editDraft(discussionId, prompt);
        else if (useWorkspaceStore.getState().drafts[discussionId] !== undefined) dispatch({ type: "draft", id: discussionId, text: prompt });
        if (isSaved && agent && !result) holdDraft(discussionId, prompt);
        const reason = result ? explainRejection(result) : agent ? "Could not confirm sending. Check the discussion before retrying." : "";
        const warning = isSaved ? reason : "Your prompt is only available in this window. Copy it before closing.";
        setUnsentPrompts((current) => new Map(current).set(discussionId, { prompt, warning }));
      }
      if (isSaved || result?.status === "accepted") clearSubmitted(place, prompt);
    }
    ideas.clearJump();
    showNew(discussionId);
    return true;
  };
  const reopen = async (discussionId: string) => {
    if (!workspace?.discussions.find(d=>d.id===discussionId)?.octie && !(await attempt(() => window.octave.reopenDiscussion(discussionId)))) return false;
    if (useWorkspaceStore.getState().workspace?.older[discussionId] === undefined) {
      const result = await window.octave.getHistory(discussionId, null).catch(() => undefined);
      if (result?.status === "loaded") dispatch({ type: "history", discussionId, before: null, page: result.page });
      else if (result?.reason === "unreadable") dispatch({ type: "history-unreadable", discussionId });
    }
    // A thread shows in a tab of its discussion, and has no place of its own.
    const { discussions } = useWorkspaceStore.getState().workspace!;
    const mainId = discussions.find(({ id }) => id === discussionId)?.focus?.mainId;
    if (mainId !== undefined && discussions.some(({ id, closedAt }) => id === mainId && closedAt === null)) {
      select(mainId);
      dispatch({ type: "thread", mainId, id: discussionId });
    } else select(discussionId);
    close();
    return true;
  };
  const updates = useUpdates(instance?.canUpdate === true);
  const updateNotice = useUpdateNotice(updates?.state, panel?.type === "settings" && panel.page.section === "updates");
  const panes = useDiscussionPanes();
  const projectChanges = useProjectChanges();
  const newProject = useNewProject();
  const knowledge = useKnowledge(panes);
  const replyKnowledge = useReplyKnowledge(selectedId, state.memoryVersion);
  const brief = useBrief(panes);
  const active = activeThread(state);
  const studio = useStudio({ panes, active });
  const ideas = useIdeas({ panes, onProblem: setProblem, onShow: showNew, onReopen: reopen });

  const openNewProject = () => {
    setUsage(false);
    ideas.clearJump();
    setProblem("");
    newProject.start(workspace?.projects.length ?? 0);
    dispatch({ type: "new-project-opened" });
    close();
  };
  const createProject = async () => {
    const created = await newProject.create();
    if (!created) return;
    // Whoever went on to other work meanwhile stays there. The project is in the sidebar.
    if (useWorkspaceStore.getState().newProjectVisit !== undefined) {
      ideas.clearJump();
      showNew(created.discussionId);
    }
    if (!created.hasRepositories) setProblem(`The repositories of ${created.name} were not saved. Add them again in the settings of the project.`);
  };

  // Keep the latest click while a dialog owns the screen, including transitions between dialogs.
  const [pendingDiscussion, setPendingDiscussion] = useState<string>();
  useEffect(() => window.octave.onNotification(setPendingDiscussion), []);
  useEffect(() => {
    if (!pendingDiscussion || panel || !workspace) return;
    setPendingDiscussion(undefined);
    if (!workspace.discussions.some((item) => item.id === pendingDiscussion && item.closedAt === null)) return;
    ideas.clearJump();
    select(pendingDiscussion);
  }, [pendingDiscussion, panel, workspace, ideas, select]);

  const discussion = workspace?.discussions.find(({ id }) => id === selectedId);
  const project = workspace?.projects.find(({ id }) => id === discussion?.homeProjectId);
  const pageProject = workspace?.projects.find(({ id }) => id === state.projectAt?.projectId);
  const ideasProject = ideasAt && workspace?.projects.find(({ id }) => id === ideasAt.projectId);
  const page = octies ? "octies" : usage ? "usage" : newProjectVisit !== undefined ? "new-project" : pageProject ? "project" : ideasProject ? "ideas" : undefined;
  const shownProjectId = (pageProject ?? ideasProject ?? project)?.id;

  const openQuickIdea = (projectId: string) => {
    ideas.clearNotice();
    setPanel({ type: "idea", projectId, discussionId: page ? null : (active ?? discussion)?.id ?? null });
  };
  // The Ideas page has the same key for its list. A new project has no ideas yet.
  const canAddIdea = !usage && shownProjectId !== undefined && page !== "ideas" && page !== "new-project";
  useShortcuts("workspace", canAddIdea ? [{ ...newIdeaKey, editing: true, disabled: coreStopped, run: () => openQuickIdea(shownProjectId) }] : []);

  if (!isReady) return null;

  const quickFix = (projectIds: string[], discussionId: string | null) => {
    setProblem("");
    setPanel({ type: "launch", intent: { type: "goal", discussionId, projectIds } });
  };
  /** Also from a project whose list is closed. */
  const openDiscussion = (discussionId: string) => {
    ideas.clearJump();
    close();
    if (workspace?.discussions.find(({ id }) => id === discussionId)?.closedAt != null) void reopen(discussionId);
    else select(discussionId);
  };

  return (
    <OpenSession value={(id) => {
      if (workspace?.discussions.some(d => d.id === id)) openDiscussion(id);
    }}>
    <div className="app">
      <Sidebar
        onOcties={openOcties}
        onUsage={() => setUsage(!usage)}
        initialWidth={workspace?.sidebarWidth ?? sidebarWidths.initial}
        instance={instance}
        updateNotice={updateNotice}
        updateHint={updates && updateHint(updates.state, updates.comparison)}
        selectedId={page ? undefined : selectedId}
        projectId={shownProjectId}
        coreStopped={coreStopped}
        onSelect={(discussionId) => {
          ideas.clearJump();
          select(discussionId);
        }}
        shownBrief={page || selectedId === undefined ? undefined : brief.shown(selectedId)}
        onBrief={(draft) => {
          ideas.clearJump();
          select(draft.discussionId);
          brief.openBrief(draft);
        }}
        onNewProject={openNewProject}
        onNewDiscussion={openNewDiscussion}
        onSettings={(page) => setPanel({ type: "settings", page })}
        page={page}
        onProject={openProject}
        onIdeas={openIdeas}
        onQuickFix={(projectId) => quickFix([projectId], null)}
      />
      {detail && octies ? (
        <Octies key={octies.source ?? "library"} onRun={openDiscussion} workspace={detail} {...octies}/>
      ) : detail && usage ? (
        <UsageDashboard workspace={detail} />
      ) : detail && page === "new-project" && newProject.draft ? (
        <NewProjectPage
          draft={newProject.draft}
          visit={newProjectVisit}
          workspace={detail}
          coreStopped={coreStopped}
          onChange={newProject.change}
          onCreate={createProject}
          onCancel={() => {
            newProject.discard();
            dispatch({ type: "new-project-closed" });
          }}
        />
      ) : detail && pageProject && state.projectAt ? (
        <ProjectPage
          key={pageProject.id}
          changes={projectChanges}
          place={state.projectAt}
          project={pageProject}
          workspace={detail}
          memoryVersion={state.memoryVersion}
          disabled={coreStopped}
          onNavigate={place => dispatch({ type: "project-opened", place })}
          onCommitDetailsWidth={width => {
            dispatch({ type: "commit-details-resized", width });
            return window.octave.saveCommitDetailsWidth(width);
          }}
          onReopen={id => ideas.show(id)}
          onOpen={openDiscussion}
        />
      ) : detail && ideasAt && ideasProject ? (
        <IdeasView
          key={ideasProject.id}
          project={ideasProject}
          place={ideasAt}
          workspace={detail}
          control={ideas}
          coreStopped={coreStopped}
          problem={coreStopped ? "Octave stopped working. Quit and start it again." : problem}
          onBack={discussion && (() => dispatch({ type: "ideas-closed" }))}
        />
      ) : workspace && discussion && project ? (
        <div key={discussion.id} className="stage">
          <Conversation
            key={active?.id ?? discussion.id}
            main={discussion}
            onThread={id => dispatch({ type: "thread", mainId: discussion.id, id })}
            discussion={active ?? discussion}
            project={project}
            coreStopped={coreStopped}
            isNew={discussion.id === createdId}
            selectProblem={state => {
              const unsent = unsentPrompts.get(discussion.id);
              if (problem) return problem;
              if (unsent && state.drafts[discussion.id] === unsent.prompt) return unsent.warning;
              return ideas.unsentProblem(discussion.id, state);
            }}
            ideas={ideas}
            studio={studio}
            replyKnowledge={replyKnowledge}
            brief={brief}
            panes={panes}
            onOpenIdea={openIdea}
            onPlanning={openDiscussion}
            onNewIdea={openQuickIdea}
            actions={{
              onOctieSettings: cap => {
                if (cap && discussion.octie && !discussion.octie.global) {
                  setUsage(false);
                  dispatch({type:"project-opened",place:{projectId:project.id,tab:"Octies",octieId:discussion.octie.templateId}});
                  close();
                }
                else showOcties(cap && discussion.octie ? { initialTab:"Global Octies",templateId:discussion.octie.templateId } : {initialTab:"Settings"});
              },
              onTemplate: openOcties,
              onRename: (title) => void attempt(() => window.octave.renameDiscussion(discussion.id, title)),
              onClose: () => {
                if (!askBeforeClosing(discussion.id)) void attempt(() => window.octave.closeDiscussion(discussion.id));
              },
              onLinks: () => setPanel({ type: "links" }),
              onDrop: (work) => void attempt(() => window.octave.implementations.drop(work.id, !work.isDropped)),
              onQuickFix: () => quickFix([project.id, ...discussion.linkedProjectIds], discussion.id),
              onExperiment: experiment => setPanel({ type: "launch", intent: { type: "goal", experiment, discussionId: discussion.id, projectIds: [project.id, ...discussion.linkedProjectIds] } }),
              onScope: () => panes.toggle(discussion.id, "scope"),
              onEditor: () => setPanel({ type: "settings", page: { section: "projects" } }),
              onRecords: () => setPanel({ type: "records" }),
              onHandoff: () => useWorkspaceStore.getState().workspace?.briefs[discussion.id]?.plan ? brief.open(discussion.id) : setPanel({ type: "handoff" }),
            }}
          />
          <DiscussionPane
            discussion={discussion}
            project={project}
            coreStopped={coreStopped}
            memoryVersion={state.memoryVersion}
            panes={panes}
            ideas={ideas}
            studio={studio}
            brief={brief}
            onBrief={(next) => dispatch({ type: "brief", discussionId: discussion.id, brief: next })}
            onHandoff={(revision) => setPanel(revision
              ? { type: "launch", intent: { type: "brief", revision, projectIds: [project.id, ...discussion.linkedProjectIds] } }
              : { type: "handoff" })}
            knowledge={knowledge}
            onKnowledge={(topic) => openProject(project.id, "Knowledge", topic)}
            replyKnowledge={replyKnowledge}
            onOpenIdea={openIdea}
          />
        </div>
      ) : (
        <Blank workspace={workspace} coreStopped={coreStopped} onNewProject={openNewProject} onProjects={() => setPanel({ type: "settings", page: { section: "projects" } })} />
      )}

      <PassingNotice control={ideas} isHidden={page === undefined && discussion !== undefined} projectId={shownProjectId} coreStopped={coreStopped} onOpenIdea={openIdea} onRetry={openQuickIdea} />
      <TerminalDialogs />
      {opened.map(({ id, panel, isLeaving }) => (
        <DialogPresence key={id} isLeaving={isLeaving} onGone={() => setOpened((current) => current.filter((entry) => entry.id !== id))}>
          {detail && panel.type === "settings" && (
            <Settings
              revision={instance?.buildRevision}
              updates={updates}
              page={panel.page}
              workspace={detail}
              memoryVersion={state.memoryVersion}
              coreStopped={coreStopped}
              problem={problem}
              onPage={(page) => setPanel({ type: "settings", page })}
              onClose={close}
              onDefaultAgent={(agent) => void attempt(() => window.octave.saveDefaultAgent(agent))}
              onNewProject={openNewProject}
              onProject={openProject}
            />
          )}
          {detail && panel.type === "discussion" && (
            <NewDiscussionDialog
              workspace={detail}
              initialProjectId={panel.projectId}
              problem={problem}
              coreStopped={coreStopped}
              onStart={newDiscussion}
              onLaunched={openDiscussion}
              onClose={close}
            />
          )}
          {detail && panel.type === "idea" && (
            <QuickIdea
              projects={detail.projects}
              initialProjectId={panel.projectId}
              discussionId={panel.discussionId}
              control={ideas}
              coreStopped={coreStopped}
              onClose={close}
            />
          )}
          {detail && discussion && panel.type === "links" && (
            <LinksDialog
              discussion={discussion}
              projects={detail.projects}
              problem={problem}
              onSave={async (projectIds, researchProjectIds) => {
                if (await attempt(() => window.octave.linkDiscussion(discussion.id, projectIds, researchProjectIds))) close();
              }}
              onClose={close}
            />
          )}
          {detail && discussion && project && (panel.type === "handoff" || panel.type === "records") && (
            <Handoff
              records={panel.type === "records"}
              disabled={coreStopped}
              discussion={discussion}
              workspace={detail}
              agent={unlessOff(detail.catalog, resolveAgent(detail, project, discussion))}
              onBrief={(brief) => dispatch({ type: "brief", discussionId: discussion.id, brief })}
              onDecide={(decision) => {
                setProblem("");
                setPanel({ type: "decision", decision });
              }}
              onShow={(entryId) => {
                close();
                void ideas.goTo({ discussionId: discussion.id, entryId, quote: "", start: null });
              }}
              onImplement={(revision) => {
                setProblem("");
                setPanel({ type: "launch", intent: { type: "brief", revision, projectIds: [project.id, ...discussion.linkedProjectIds] } });
              }}
              onOpen={openDiscussion}
              onClose={close}
            />
          )}
          {detail && panel.type === "launch" && (
            <LaunchDialog
              intent={panel.intent}
              agent={launchAgent(detail, panel.intent)}
              workspace={detail}
              disabled={coreStopped}
              onLaunched={openDiscussion}
              onClose={close}
            />
          )}
          {panel.type === "decision" && (
            <DecisionDialog
              draft={panel.decision}
              problem={problem}
              onSave={async (decision) => {
                if (await attempt(() => window.octave.saveDecision(decision))) setPanel({ type: "records" });
              }}
              onClose={() => setPanel({ type: "records" })}
            />
          )}
        </DialogPresence>
      ))}
    </div>
    </OpenSession>
  );
}

/** The agent of the discussion where the work comes from, or that of its project. New work never starts with one that is off. */
function launchAgent(workspace: WorkspaceData, intent: LaunchIntent) {
  const { catalog, projects, discussions } = workspace;
  const originId = intent.type === "brief" ? intent.revision.discussionId : intent.discussionId;
  return unlessOff(catalog, resolveAgent(workspace, projects.find(({ id }) => id === intent.projectIds[0])!, discussions.find(({ id }) => id === originId) ?? { agent: null }));
}

/** An empty discussion that is already there, so repeated clicks do not fill the sidebar. */
async function findUnused({ discussions, codeComments, designComments, ideas, designs, implementations, briefs, briefWork, decisions }: WorkspaceData, projectId: string) {
  const { runs, readDraft } = useWorkspaceStore.getState();
  const candidates = discussions.filter(({ id, homeProjectId, closedAt, isTitleProvisional, agent, linkedProjectIds, runnerId }) => {
    if (runnerId) return false;
    if (homeProjectId !== projectId || closedAt !== null || !isTitleProvisional || agent || linkedProjectIds.length) return false;
    if (briefs[id]) return false;
    const belongsToDiscussion = (item: { discussionId: string }) => item.discussionId === id;
    return ![runs, codeComments, designComments, decisions, ideas.links, designs.revisions, implementations, briefWork.drafts, briefWork.revisions].some((items) => items.some(belongsToDiscussion));
  });
  // One whose draft cannot be read is not known to be empty.
  for (const candidate of candidates) if ((await readDraft(candidate.id).catch(() => undefined)) === "") return candidate;
  return undefined;
}

function Blank({ workspace, coreStopped, onNewProject, onProjects }: { workspace: Pick<WorkspaceData, "projects"> | undefined; coreStopped: boolean; onNewProject: () => void; onProjects: () => void }) {
  if (coreStopped || !workspace) {
    return (
      <main className="blank">
        <h1>Octave stopped working</h1>
        <p>Quit and start Octave again. Your work is saved.</p>
      </main>
    );
  }
  const isEmpty = workspace.projects.length === 0;
  return (
    <main className="blank">
      <h1>{isEmpty ? "Start with a project" : "No open discussions"}</h1>
      <p>{isEmpty ? "A name is enough. You can think and discuss without a repository." : "Closed discussions are kept with their project."}</p>
      <div className="blank-actions">
        {isEmpty ? (
          <button className="primary" onClick={onNewProject}>
            Create your first project
          </button>
        ) : (
          <button className="primary" onClick={onProjects}>
            Show projects
          </button>
        )}
      </div>
    </main>
  );
}
