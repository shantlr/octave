import type { WorkspaceData } from "./workspace-state.ts";
import type { RepositoryChoice } from "./review/repositories-field.tsx";
import { ProjectPage, useProjectDrafts } from "./project-page.tsx";
import { settingsKey } from "./shortcuts.ts";
import { useShortcuts } from "./ui/keys.ts";
import { OpenSession } from "./markdown.tsx";
import { DiscussionPane } from "./discussion-pane.tsx";
import { resolveAgent, sidebarWidths, type AgentDefault, type InstanceSummary, type Project } from "@octave/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { explainRejection } from "./agent-choice.tsx";
import { sendDraft } from "./submissions.ts";
import { NewDiscussionDialog } from "./new-discussion.tsx";
import { Conversation } from "./conversation/conversation.tsx";
import { DialogPresence } from "./controls.tsx";
import { DecisionDialog, type DecisionDraft } from "./decision.tsx";
import { Handoff } from "./handoff.tsx";
import "./ideas/ideas.css";
import { IdeasView } from "./ideas/ideas-view.tsx";
import { Suggestions } from "./ideas/suggestions.tsx";
import { useIdeas } from "./ideas/use-ideas.ts";
import { ScopeDialog } from "./implementation/implementation-view.tsx";
import { LaunchDialog, type LaunchIntent } from "./implementation/launch-dialog.tsx";
import { useDiscussionPanes } from "./panes.ts";
import { useBrief } from "./brief/use-brief.ts";
import "./studio/studio.css";
import { useStudio } from "./studio/use-studio.ts";
import "./knowledge/knowledge.css";
import { useKnowledge } from "./knowledge/use-knowledge.ts";
import { useReplyKnowledge } from "./reply-sources/use-reply-knowledge.ts";
import { LinksDialog, ProjectEditor } from "./project-editor.tsx";
import "./review/associations.css";
import "./review/review.css";
import { Settings, type SettingsPage } from "./settings.tsx";
import { Sidebar } from "./sidebar.tsx";
import "./updates/updates.css";
import { useUpdateNotice } from "./updates/use-update-notice.ts";
import { updateHint } from "./updates/update-words.ts";
import { useUpdates } from "./updates/use-updates.ts";
import { useWorkspace, useWorkspaceStore } from "./workspace.ts";

/** One dialog at a time. */
type Panel =
  | { type: "discussion"; projectId: string; returnTo?: SettingsPage }
  | { type: "settings"; page: SettingsPage }
  /** Without a project, a new one is created. */
  | { type: "project"; project?: Project; returnTo?: SettingsPage }
  | { type: "links" }
  | { type: "handoff" | "records" }
  | { type: "launch"; intent: LaunchIntent }
  /** The approved brief or the goal of the implementation on screen. */
  | { type: "scope" }
  | { type: "suggestions"; projectId: string }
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
  const [opened, setOpened] = useState<OpenedPanel[]>([]);
  const panel = opened.find(({ isLeaving }) => !isLeaving)?.panel;
  const [createdId, setCreatedId] = useState<string>();
  const [problem, setProblem] = useState("");
  /** Why the first prompt of a discussion is still a draft. */
  const [unsentPrompts, setUnsentPrompts] = useState<ReadonlyMap<string, { prompt: string; warning: string }>>(new Map());
  const { workspace, selectedId, ideasAt, coreStopped } = state;
  const detail = useWorkspaceStore(store => opened.length || state.projectAt || ideasAt ? store.workspace : undefined);
  const isReady = instance !== undefined && (workspace !== undefined || coreStopped);

  useEffect(() => {
    void window.octave.getInstance().then(setInstance);
  }, []);

  // The window appears only after its first complete screen has been drawn.
  useEffect(() => {
    if (isReady) void window.octave.reportReady();
  }, [isReady]);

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

  const openProject = (projectId: string, tab: "Settings" | "History" = "Settings") => {
    ideas.clearJump();
    setProblem("");
    dispatch({ type: "project-opened", place: { projectId, tab } });
    close();
  };

  const openIdeas = (projectId: string, ideaId?: string) => {
    setProblem("");
    ideas.clearJump();
    dispatch({ type: "ideas-opened", place: { projectId, ...(ideaId !== undefined && { ideaId }) } });
    close();
  };

  const openNewDiscussion = (projectId: string) => {
    setProblem("");
    setPanel({ type: "discussion", projectId, ...(panel?.type === "settings" && { returnTo: panel.page }) });
  };
  const newDiscussion = async (projectId: string, prompt: string, agent: AgentDefault, explicit: boolean) => {
    const { workspace: current, clearSubmitted, editDraft, holdDraft } = useWorkspaceStore.getState();
    const unused = current ? await findUnused(current, projectId) : undefined;
    const discussionId = unused?.id ?? `discussion-${crypto.randomUUID()}`;
    if (!unused && !(await attempt(() => window.octave.createDiscussion(discussionId, projectId)))) return false;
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
    if (!(await attempt(() => window.octave.reopenDiscussion(discussionId)))) return false;
    if (useWorkspaceStore.getState().workspace?.older[discussionId] === undefined) {
      const result = await window.octave.getHistory(discussionId, null).catch(() => undefined);
      if (result?.status === "loaded") dispatch({ type: "history", discussionId, before: null, page: result.page });
    }
    select(discussionId);
    close();
    return true;
  };
  const updates = useUpdates(instance?.canUpdate === true);
  const updateNotice = useUpdateNotice(updates?.state, panel?.type === "settings" && panel.page.section === "updates");
  const panes = useDiscussionPanes();
  const projectDrafts = useProjectDrafts();
  const knowledge = useKnowledge(panes);
  const replyKnowledge = useReplyKnowledge(selectedId, state.memoryVersion);
  const brief = useBrief(panes);
  const studio = useStudio({ panes });
  const ideas = useIdeas({ panes, onProblem: setProblem, onShow: showNew, onReopen: reopen });

  const updateProject = async (edited: Project, repositories: RepositoryChoice[]) => {
    const original = useWorkspaceStore.getState().workspace?.repositories.filter(repo => repo.projectId === edited.id) ?? [];
    const paths = repositories.map(repo => repo.path);
    const updated = await window.octave.updateProject(edited);
    if (updated.status !== "accepted") return updated;
    if (JSON.stringify(original.map(repo => repo.path)) !== JSON.stringify(paths)) {
      const saved = await window.octave.review.saveRepositories(edited.id, paths);
      if (saved.status !== "accepted") return saved;
    }
    for (const { id, delivery } of repositories) {
      if (!id || !delivery || JSON.stringify(delivery) === JSON.stringify(original.find(repo => repo.id === id)?.delivery)) continue;
      const saved = await window.octave.completion.saveDelivery(id, delivery);
      if (saved.status !== "accepted") return saved;
    }
    return updated;
  };

  const saveProject = async (project: Project, repositories: RepositoryChoice[]) => {
    if (panel?.type === "project" && panel.project) {
      if (!(await attempt(() => updateProject(project, repositories)))) return false;
      setPanel(panel.returnTo && { type: "settings", page: panel.returnTo });
      return true;
    }
    const paths = repositories.map(repo => repo.path);
    const discussionId = `discussion-${crypto.randomUUID()}`;
    if (!(await attempt(() => window.octave.createProject(project, discussionId)))) return false;
    const hasRepositories = !paths.length || await attempt(() => window.octave.review.saveRepositories(project.id, paths));
    showNew(discussionId);
    if (!hasRepositories) setProblem("The repositories were not saved. Add them again in the settings of the project.");
    return true;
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

  if (!isReady) return null;

  const discussion = workspace?.discussions.find(({ id }) => id === selectedId);
  const project = workspace?.projects.find(({ id }) => id === discussion?.homeProjectId);
  const implementation = detail?.implementations.find(({ discussionId }) => discussionId === selectedId);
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
  const pageProject = workspace?.projects.find(({ id }) => id === state.projectAt?.projectId);
  const ideasProject = ideasAt && workspace?.projects.find(({ id }) => id === ideasAt.projectId);

  return (
    <OpenSession value={(id) => {
      if (workspace?.discussions.some(d => d.id === id)) openDiscussion(id);
    }}>
    <div className="app">
      <Sidebar
        initialWidth={workspace?.sidebarWidth ?? sidebarWidths.initial}
        instance={instance}
        updateNotice={updateNotice}
        updateHint={updates && updateHint(updates.state, updates.comparison)}
        selectedId={ideasProject || pageProject ? undefined : selectedId}
        projectId={pageProject?.id ?? ideasProject?.id ?? project?.id}
        coreStopped={coreStopped}
        onSelect={(discussionId) => {
          ideas.clearJump();
          select(discussionId);
        }}
        onNewProject={() => setPanel({ type: "project" })}
        onNewDiscussion={openNewDiscussion}
        onSettings={(page) => setPanel({ type: "settings", page })}
        showingProject={!!pageProject}
        onProject={openProject}
        onIdeas={openIdeas}
        onQuickFix={(projectId) => quickFix([projectId], null)}
      />
      {detail && pageProject && state.projectAt ? (
        <ProjectPage
          key={pageProject.id}
          {...projectDrafts}
          place={state.projectAt}
          project={pageProject}
          workspace={detail}
          memoryVersion={state.memoryVersion}
          disabled={coreStopped}
          onNavigate={place => dispatch({ type: "project-opened", place })}
          onReopen={id => void ideas.show(id)}
          onSave={updateProject}
        />
      ) : detail && ideasProject ? (
        <IdeasView
          key={ideasProject.id}
          project={ideasProject}
          ideaId={ideasAt?.ideaId}
          workspace={detail}
          control={ideas}
          coreStopped={coreStopped}
          problem={coreStopped ? "Octave stopped working. Quit and start it again." : problem}
          onSuggestions={() => setPanel({ type: "suggestions", projectId: ideasProject.id })}
          onBack={discussion && (() => dispatch({ type: "ideas-closed" }))}
        />
      ) : workspace && discussion && project ? (
        <div key={discussion.id} className="stage">
          <Conversation
            discussion={discussion}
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
            onOpenIdea={(id) => openIdeas(project.id, id)}
            onPlanning={openDiscussion}
            actions={{
              onRename: (title) => void attempt(() => window.octave.renameDiscussion(discussion.id, title)),
              onClose: () => void attempt(() => window.octave.closeDiscussion(discussion.id)),
              onLinks: () => setPanel({ type: "links" }),
              onDrop: (work) => void attempt(() => window.octave.implementations.drop(work.id, !work.isDropped)),
              onQuickFix: () => quickFix([project.id, ...discussion.linkedProjectIds], discussion.id),
              onScope: () => setPanel({ type: "scope" }),
              onSuggestions: () => setPanel({ type: "suggestions", projectId: project.id }),
              onIdeas: () => openIdeas(project.id),
              onRecords: () => setPanel({ type: "records" }),
              onHandoff: () => setPanel({ type: "handoff" }),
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
            onHandoff={() => setPanel({ type: "handoff" })}
            knowledge={knowledge}
            replyKnowledge={replyKnowledge}
            onOpenIdea={(id) => openIdeas(project.id, id)}
          />
        </div>
      ) : (
        <Blank workspace={workspace} coreStopped={coreStopped} onNewProject={() => setPanel({ type: "project" })} onProjects={() => setPanel({ type: "settings", page: { section: "projects" } })} />
      )}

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
              onNewProject={() => setPanel({ type: "project" })}
              onEditProject={(edited) => {
                // Resume a pending edit instead of starting a competing draft in a dialog.
                if (projectDrafts.drafts[edited.id]) openProject(edited.id);
                else setPanel({ type: "project", project: edited, returnTo: panel.page });
              }}
              onNewDiscussion={openNewDiscussion}
              onOpen={(discussionId) => {
                ideas.clearJump();
                select(discussionId);
                close();
              }}
              onReopen={(discussionId) => void ideas.show(discussionId)}
              onIdeas={openIdeas}
            />
          )}
          {detail && panel.type === "suggestions" && (
            <Suggestions
              project={detail.projects.find(({ id }) => id === panel.projectId)!}
              workspace={detail}
              control={ideas}
              coreStopped={coreStopped}
              onIdeas={() => openIdeas(panel.projectId)}
              onClose={close}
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
              onClose={() => setPanel(panel.returnTo && { type: "settings", page: panel.returnTo })}
            />
          )}
          {detail && panel.type === "project" && (
            <ProjectEditor
              project={panel.project}
              position={detail.projects.length}
              workspace={detail}
              problem={problem}
              onSave={saveProject}
              onClose={() => setPanel(panel.returnTo && { type: "settings", page: panel.returnTo })}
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
              agent={resolveAgent(detail.defaultAgent, project, discussion)}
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
          {implementation && panel.type === "scope" && <ScopeDialog implementation={implementation} onClose={close} />}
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

/** The agent of the discussion where the work comes from, or that of its project. */
function launchAgent({ defaultAgent, projects, discussions }: WorkspaceData, intent: LaunchIntent) {
  const originId = intent.type === "brief" ? intent.revision.discussionId : intent.discussionId;
  return resolveAgent(defaultAgent, projects.find(({ id }) => id === intent.projectIds[0])!, discussions.find(({ id }) => id === originId) ?? { agent: null });
}

/** An empty discussion that is already there, so repeated clicks do not fill the sidebar. */
async function findUnused({ discussions, codeComments, designComments, ideas, designs, implementations, briefs, briefWork, decisions }: WorkspaceData, projectId: string) {
  const { runs, readDraft } = useWorkspaceStore.getState();
  const candidates = discussions.filter(({ id, homeProjectId, closedAt, isTitleProvisional, agent, linkedProjectIds }) => {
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
