import { FilePane } from "./file-preview.tsx";
import { emptyBrief, isPreparing, resolveAgent, sidebarWidths, type AgentDefault, type InstanceSummary, type Project, type RepositoryDelivery, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useState } from "react";
import { explainRejection } from "./agent-choice.tsx";
import { forgetSubmission, submissionFor } from "./submissions.ts";
import { NewDiscussionDialog } from "./new-discussion.tsx";
import { Conversation } from "./conversation.tsx";
import { DialogPresence, Icon } from "./controls.tsx";
import { DecisionDialog, type DecisionDraft } from "./decision.tsx";
import { Handoff } from "./handoff.tsx";
import { ConversationTools } from "./ideas/conversation-tools.tsx";
import "./ideas/ideas.css";
import { pendingOf } from "./ideas/ideas-state.ts";
import { IdeasView } from "./ideas/ideas-view.tsx";
import { LinkedNotes } from "./ideas/linked-notes.tsx";
import { SuggestionsButton } from "./ideas/links.tsx";
import { Suggestions } from "./ideas/suggestions.tsx";
import { useIdeas } from "./ideas/use-ideas.ts";
import { ImplementationIntroduction, ImplementationState, ScopeDialog } from "./implementation/implementation-view.tsx";
import { LaunchDialog, type LaunchIntent } from "./implementation/launch-dialog.tsx";
import { explainSilence, scopeName } from "./implementation/words.ts";
import { Approvals } from "./studio/approvals.tsx";
import { useDiscussionPanes } from "./studio/panes.ts";
import { ReplyDesigns } from "./studio/reply-designs.tsx";
import { StudioButton } from "./studio/studio-button.tsx";
import "./studio/studio.css";
import { Studio } from "./studio/studio.tsx";
import { useStudio } from "./studio/use-studio.ts";
import "./knowledge/knowledge.css";
import { KnowledgePane } from "./knowledge/knowledge-pane.tsx";
import { useKnowledge } from "./knowledge/use-knowledge.ts";
import { LinksDialog, ProjectEditor } from "./project-editor.tsx";
import "./review/associations.css";
import { ReviewPane } from "./review/review-app.tsx";
import "./review/review.css";
import { ReviewButton } from "./review/draft-comments.tsx";
import { Settings, type SettingsPage } from "./settings.tsx";
import { Sidebar } from "./sidebar.tsx";
import { useWorkspace } from "./workspace.ts";

/** One dialog at a time. */
type Panel =
  | { type: "discussion"; projectId: string; returnTo?: SettingsPage }
  | { type: "settings"; page: SettingsPage }
  /** Without a project, a new one is created. */
  | { type: "project"; project?: Project; returnTo?: SettingsPage }
  | { type: "links" }
  | { type: "handoff" }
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
  /** Only matters in a small window with the Studio open. */
  const [isListShown, setIsListShown] = useState(false);
  const { workspace, selectedId, ideasAt, unread, coreStopped } = state;
  const isReady = instance !== undefined && (workspace !== undefined || coreStopped);

  useEffect(() => {
    void window.octave.getInstance().then(setInstance);
  }, []);

  // The window appears only after its first complete screen has been drawn.
  useEffect(() => {
    if (isReady) void window.octave.reportReady();
  }, [isReady]);

  useEffect(() => {
    const open = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "," || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      const id = crypto.randomUUID();
      setOpened((current) => (current.some(({ isLeaving }) => !isLeaving) ? current : replacePanel(current, { type: "settings", page: { section: "agents" } }, id)));
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);

  const setPanel = (next: Panel | undefined) => {
    const id = crypto.randomUUID();
    setOpened((current) => replacePanel(current, next, id));
  };
  const close = () => setPanel(undefined);
  const select = (discussionId: string) => {
    setProblem("");
    setIsListShown(false);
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
    setProblem(isDone ? "" : result.reason === "run-active" ? (workspace?.implementations.some(({ discussionId, completion }) => discussionId === selectedId && completion) ? "The work is being merged or cleaned up. Wait a moment, then try again." : "The agent is still working. Stop it first.") : result.reason === "draft-active" ? "A brief is still being drafted. Stop it in Handoff before you close the discussion." : result.reason === "unknown-branch" ? "The branch for merges is not there any more. Choose another one." : "That change was not saved. Try again.");
    return isDone;
  };

  const openIdeas = (projectId: string, ideaId?: string) => {
    setProblem("");
    setIsListShown(false);
    ideas.clearJump();
    dispatch({ type: "ideas-opened", place: { projectId, ...(ideaId !== undefined && { ideaId }) } });
    close();
  };

  const openNewDiscussion = (projectId: string) => {
    setProblem("");
    setPanel({ type: "discussion", projectId, ...(panel?.type === "settings" && { returnTo: panel.page }) });
  };
  const newDiscussion = async (projectId: string, prompt: string, agent: AgentDefault, title?: string) => {
    const unused = title === undefined && workspace ? findUnused(workspace, projectId) : undefined;
    const discussionId = unused?.id ?? `discussion-${crypto.randomUUID()}`;
    if (!unused && !(await attempt(() => window.octave.createDiscussion(discussionId, projectId, title)))) return;
    if (prompt) {
      // Saved first, because the core removes the draft together with accepting the message. Afterwards, a sent prompt could come back as a draft.
      const isSaved = await window.octave.saveDraft(discussionId, prompt).then(({ status }) => status === "saved", () => false);
      const result = agent && (await window.octave.submitMessage(discussionId, submissionFor(discussionId, prompt), prompt, agent, { text: prompt, commentIds: [] }).catch(() => undefined));
      if (result && (result.status === "accepted" || result.reason === "submission-conflict")) forgetSubmission(discussionId);
      if (result?.status !== "accepted") {
        dispatch({ type: "draft", discussionId, text: prompt });
        const reason = result ? explainRejection(result) : agent ? "Could not confirm sending. Check the discussion before retrying." : "";
        const warning = isSaved ? reason : "Your prompt is only available in this window. Copy it before closing.";
        setUnsentPrompts((current) => new Map(current).set(discussionId, { prompt, warning }));
      }
    }
    ideas.clearJump();
    showNew(discussionId);
  };
  /** Only as long as the draft is that prompt. Sending or changing it settles the matter. */
  const promptProblem = (discussionId: string) => {
    const unsent = unsentPrompts.get(discussionId);
    return unsent && workspace?.drafts[discussionId] === unsent.prompt ? unsent.warning : "";
  };
  const reopen = async (discussionId: string) => {
    if (!(await attempt(() => window.octave.reopenDiscussion(discussionId)))) return false;
    if (workspace?.older[discussionId] === undefined) {
      const result = await window.octave.getHistory(discussionId, null).catch(() => undefined);
      if (result?.status === "loaded") dispatch({ type: "history", discussionId, page: result.page });
    }
    select(discussionId);
    close();
    return true;
  };
  const [reviewWidth, setReviewWidth] = useState<number>();
  const [reviewTarget, setReviewTarget] = useState<{ discussionId: string; id: string }>();
  const panes = useDiscussionPanes();
  const [fileTargets, setFileTargets] = useState<Record<string, string>>({});
  const knowledge = useKnowledge(panes);
  const studio = useStudio({ workspace, dispatch, panes });
  const ideas = useIdeas({ workspace, dispatch, panes, onProblem: setProblem, onShow: showNew, onReopen: reopen });

  /** Without a change, nothing is written, so a project without a repository never gets to know about them. */
  const saveRepositories = async (projectId: string, paths: string[]) => {
    const saved = workspace?.repositories.filter((repository) => repository.projectId === projectId).map(({ path }) => path) ?? [];
    return JSON.stringify(saved) === JSON.stringify(paths) || (await attempt(() => window.octave.review.saveRepositories(projectId, paths)));
  };
  const saveProject = async (project: Project, repositoryPaths: string[], deliveries: ReadonlyMap<string, RepositoryDelivery>) => {
    if (panel?.type === "project" && panel.project) {
      if (!(await attempt(() => window.octave.updateProject(project))) || !(await saveRepositories(project.id, repositoryPaths))) return false;
      for (const [repositoryId, delivery] of deliveries) if (!(await attempt(() => window.octave.completion.saveDelivery(repositoryId, delivery)))) return false;
      setPanel(panel.returnTo && { type: "settings", page: panel.returnTo });
      return true;
    }
    const discussionId = `discussion-${crypto.randomUUID()}`;
    if (!(await attempt(() => window.octave.createProject(project, discussionId)))) return false;
    const hasRepositories = await saveRepositories(project.id, repositoryPaths);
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
  const implementation = workspace?.implementations.find(({ discussionId }) => discussionId === selectedId);
  const isUnderway = workspace?.runs.some(({ discussionId }) => discussionId === selectedId) ?? false;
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
  const pending = workspace && project ? pendingOf(workspace.ideas, project.id) : [];
  const ideasProject = ideasAt && workspace?.projects.find(({ id }) => id === ideasAt.projectId);

  return (
    <div className="app" data-list={isListShown || undefined}>
      <Sidebar
        initialWidth={workspace?.sidebarWidth ?? sidebarWidths.initial}
        instance={instance}
        workspace={workspace}
        selectedId={ideasProject ? undefined : selectedId}
        projectId={ideasProject?.id ?? project?.id}
        unread={unread}
        coreStopped={coreStopped}
        onSelect={(discussionId) => {
          ideas.clearJump();
          select(discussionId);
        }}
        newDialogOpen={panel?.type === "discussion" || (panel?.type === "project" && !panel.project && !workspace?.projects.length)}
        onNewProject={() => setPanel({ type: "project" })}
        onNewDiscussion={openNewDiscussion}
        onSettings={(page) => setPanel({ type: "settings", page })}
        onEditProject={(edited) => setPanel({ type: "project", project: edited })}
        onIdeas={openIdeas}
        onQuickFix={(projectId) => quickFix([projectId], null)}
      />
      {workspace && ideasProject ? (
        <IdeasView
          key={ideasProject.id}
          project={ideasProject}
          ideaId={ideasAt?.ideaId}
          workspace={workspace}
          control={ideas}
          coreStopped={coreStopped}
          problem={coreStopped ? "Octave stopped working. Quit and start it again." : problem}
          onOpen={(ideaId) => openIdeas(ideasProject.id, ideaId)}
          onSuggestions={() => setPanel({ type: "suggestions", projectId: ideasProject.id })}
          onBack={discussion && (() => dispatch({ type: "ideas-closed" }))}
        />
      ) : workspace && discussion && project ? (
        <Conversation
          key={discussion.id}
          discussion={discussion}
          agent={resolveAgent(workspace.defaultAgent, project, discussion)}
          projectAgent={resolveAgent(workspace.defaultAgent, project, { agent: null })}
          workspace={workspace}
          coreStopped={coreStopped}
          isNew={discussion.id === createdId}
          problem={problem || promptProblem(discussion.id) || ideas.unsentProblem(discussion.id)}
          onDraft={(text) => dispatch({ type: "draft", discussionId: discussion.id, text })}
          onDraftSent={(text) => dispatch({ type: "draft-sent", discussionId: discussion.id, text })}
          onHistory={(page) => dispatch({ type: "history", discussionId: discussion.id, page })}
          onRename={(title) => void attempt(() => window.octave.renameDiscussion(discussion.id, title))}
          onClose={() => void attempt(() => window.octave.closeDiscussion(discussion.id))}
          onLinks={() => setPanel({ type: "links" })}
          menuItems={
            implementation ? (
              <button disabled={coreStopped} title="Changes no file and no branch" onClick={() => void attempt(() => window.octave.implementations.drop(implementation.id, !implementation.isDropped))}>
                {implementation.isDropped ? "Take this work up again" : "Drop this work"}
              </button>
            ) : (
              <button disabled={coreStopped} onClick={() => quickFix([project.id, ...discussion.linkedProjectIds], discussion.id)}>
                Quick fix…
              </button>
            )
          }
          introduction={implementation && <ImplementationIntroduction isUnderway={isUnderway} implementation={implementation} workspace={workspace} disabled={coreStopped} onScope={() => setPanel({ type: "scope" })} onPlanning={openDiscussion} />}
          blocked={implementation && explainSilence(implementation)}
          isPreparing={implementation !== undefined && isPreparing(implementation)}
          headerActions={
            <>
              {/* Only seen while a small window gives the place of the list to the Studio. */}
              <button className="quiet show-discussions" aria-label="Show discussions" title="Show discussions" aria-expanded={isListShown} onClick={() => setIsListShown(true)}>
                <Icon name="list" />
              </button>
              {pending.length > 0 && <SuggestionsButton count={pending.length} onOpen={() => setPanel({ type: "suggestions", projectId: project.id })} />}
              {implementation ? (
                <>
                  {/* Reserved for M4-C: the terminal and "Open in", for this discussion alone. They ask the core where the checkout is. */}
                  <div className="workspace-actions" />
                  <button className="outline" onClick={() => setPanel({ type: "scope" })}>
                    {scopeName(implementation)}
                  </button>
                </>
              ) : (
                <button className="outline" onClick={() => openIdeas(project.id)}>
                  Ideas
                </button>
              )}
              <button className="outline knowledge-button" aria-label="Knowledge" aria-pressed={knowledge.isOpen(discussion.id)} title="What the agent is told besides your message" onClick={() => knowledge.toggle(discussion.id)}>
                <Icon name="knowledge" />
                <span>Knowledge</span>
              </button>
              <ReviewButton
                discussion={discussion}
                repositories={workspace.repositories}
                implementation={implementation}
                disabled={coreStopped}
                isOpen={panes.isOpen(discussion.id, "review")}
                onOpen={() => {
                  setReviewTarget(undefined);
                  panes.toggle(discussion.id, "review");
                }}
              />
              {!implementation && (
                <button className="primary" disabled={coreStopped} onClick={() => setPanel({ type: "handoff" })}>
                  Handoff
                </button>
              )}
            </>
          }
          tools={(message) => (
            <>
              {implementation && <ImplementationState implementation={implementation} disabled={coreStopped} isUnderway={isUnderway} onContinue={() => quickFix([project.id, ...discussion.linkedProjectIds], discussion.id)} />}
              <ConversationTools discussion={discussion} workspace={workspace} control={ideas} coreStopped={coreStopped} message={message} onOpenIdea={(ideaId) => openIdeas(project.id, ideaId)}>
                <StudioButton discussion={discussion} control={studio} message={message} />
              </ConversationTools>
            </>
          )}
          afterReply={(entry) => <ReplyDesigns entry={entry} discussion={discussion} workspace={workspace} control={studio} disabled={coreStopped} />}
          afterRun={(runId) => <Approvals discussion={discussion} runId={runId} workspace={workspace} control={studio} />}
          onSaveIdea={({ id, entryId, quote, start }, words) => ideas.saveFrom(project.id, `idea-${id}`, words || quote, { discussionId: discussion.id, entryId, quote, start })}
          jump={ideas.jump?.source.discussionId === discussion.id ? ideas.jump : undefined}
          onOpenFile={(target) => {
            setFileTargets((current) => ({ ...current, [discussion.id]: target }));
            panes.show(discussion.id, "file");
          }}
          onReviewComment={(id) => {
            setReviewTarget({ discussionId: discussion.id, id });
            panes.show(discussion.id, "review");
          }}
          onJumped={ideas.clearJump}
        />
      ) : (
        <Blank workspace={workspace} coreStopped={coreStopped} onNewProject={() => setPanel({ type: "project" })} onProjects={() => setPanel({ type: "settings", page: { section: "projects" } })} />
      )}
      {workspace && discussion && project && !ideasProject && ideas.isPaneOpen(discussion.id) && (
        <LinkedNotes key={`notes-${discussion.id}`} discussion={discussion} workspace={workspace} control={ideas} coreStopped={coreStopped} onOpenIdea={(ideaId) => openIdeas(project.id, ideaId)} />
      )}
      {workspace && discussion && project && !ideasProject && panes.isOpen(discussion.id, "file") && (
        <>
          <FilePane key={discussion.id} discussionId={discussion.id} target={fileTargets[discussion.id]!} onClose={() => panes.toggle(discussion.id, "file")} />
          <button className="hide-discussions" aria-label="Hide discussions" onClick={() => setIsListShown(false)} />
        </>
      )}
      {workspace && discussion && project && !ideasProject && panes.isOpen(discussion.id, "review") && (
        <>
          <ReviewPane
            key={`review-${discussion.id}`}
            discussionId={discussion.id}
            initialWidth={reviewWidth ?? Math.round(window.innerWidth * 0.56)}
            onWidth={setReviewWidth}
            wantedId={reviewTarget?.discussionId === discussion.id ? reviewTarget.id : undefined}
            onHandled={() => setReviewTarget(undefined)}
            onClose={() => panes.toggle(discussion.id, "review")}
          />
          <button className="hide-discussions" aria-label="Hide discussions" onClick={() => setIsListShown(false)} />
        </>
      )}
      {workspace && discussion && project && !ideasProject && studio.isOpen(discussion.id) && (
        <>
          <Studio key={`studio-${discussion.id}`} discussion={discussion} workspace={workspace} control={studio} coreStopped={coreStopped} />
          <button className="hide-discussions" aria-label="Hide discussions" onClick={() => setIsListShown(false)} />
        </>
      )}
      {workspace && discussion && project && !ideasProject && knowledge.isOpen(discussion.id) && (
        <>
          <KnowledgePane
            key={`knowledge-${discussion.id}`}
            discussion={discussion}
            workspace={workspace}
            agent={resolveAgent(workspace.defaultAgent, project, discussion)}
            memoryVersion={state.memoryVersion}
            control={knowledge}
            coreStopped={coreStopped}
            onShow={({ discussionId, entryId }, excerpt) => void ideas.goTo({ discussionId, entryId, quote: excerpt, start: null })}
          />
          <button className="hide-discussions" aria-label="Hide discussions" onClick={() => setIsListShown(false)} />
        </>
      )}

      {opened.map(({ id, panel, isLeaving }) => (
        <DialogPresence key={id} isLeaving={isLeaving} onGone={() => setOpened((current) => current.filter((entry) => entry.id !== id))}>
          {workspace && panel.type === "settings" && (
            <Settings
              revision={instance?.buildRevision}
              page={panel.page}
              workspace={workspace}
              memoryVersion={state.memoryVersion}
              coreStopped={coreStopped}
              problem={problem}
              onPage={(page) => setPanel({ type: "settings", page })}
              onClose={close}
              onDefaultAgent={(agent) => void attempt(() => window.octave.saveDefaultAgent(agent))}
              onNewProject={() => setPanel({ type: "project" })}
              onEditProject={(edited) => setPanel({ type: "project", project: edited, returnTo: panel.page })}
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
          {workspace && panel.type === "suggestions" && (
            <Suggestions
              project={workspace.projects.find(({ id }) => id === panel.projectId)!}
              workspace={workspace}
              control={ideas}
              coreStopped={coreStopped}
              onIdeas={() => openIdeas(panel.projectId)}
              onClose={close}
            />
          )}
          {workspace && panel.type === "discussion" && (
            <NewDiscussionDialog
              workspace={workspace}
              initialProjectId={panel.projectId}
              problem={problem}
              coreStopped={coreStopped}
              onStart={newDiscussion}
              onClose={() => setPanel(panel.returnTo && { type: "settings", page: panel.returnTo })}
            />
          )}
          {workspace && panel.type === "project" && (
            <ProjectEditor
              project={panel.project}
              position={workspace.projects.length}
              workspace={workspace}
              problem={problem}
              onSave={saveProject}
              onClose={() => setPanel(panel.returnTo && { type: "settings", page: panel.returnTo })}
            />
          )}
          {workspace && discussion && panel.type === "links" && (
            <LinksDialog
              discussion={discussion}
              projects={workspace.projects}
              problem={problem}
              onSave={async (projectIds, researchProjectIds) => {
                if (await attempt(() => window.octave.linkDiscussion(discussion.id, projectIds, researchProjectIds))) close();
              }}
              onClose={close}
            />
          )}
          {workspace && discussion && project && panel.type === "handoff" && (
            <Handoff
              discussion={discussion}
              workspace={workspace}
              brief={workspace.briefs[discussion.id] ?? emptyBrief}
              agent={resolveAgent(workspace.defaultAgent, project, discussion)}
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
          {workspace && panel.type === "launch" && (
            <LaunchDialog
              intent={panel.intent}
              agent={launchAgent(workspace, panel.intent)}
              workspace={workspace}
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
                if (await attempt(() => window.octave.saveDecision(decision))) setPanel({ type: "handoff" });
              }}
              onClose={() => setPanel({ type: "handoff" })}
            />
          )}
        </DialogPresence>
      ))}
    </div>
  );
}

/** The agent of the discussion where the work comes from, or that of its project. */
function launchAgent({ defaultAgent, projects, discussions }: WorkspaceSnapshot, intent: LaunchIntent) {
  const originId = intent.type === "brief" ? intent.revision.discussionId : intent.discussionId;
  return resolveAgent(defaultAgent, projects.find(({ id }) => id === intent.projectIds[0])!, discussions.find(({ id }) => id === originId) ?? { agent: null });
}

/** An empty discussion that is already there, so repeated clicks do not fill the sidebar. */
function findUnused({ discussions, runs, drafts, codeComments, ideas, designs, implementations, briefs, briefWork, decisions }: WorkspaceSnapshot, projectId: string) {
  return discussions.find(({ id, homeProjectId, closedAt, isTitleProvisional, agent, linkedProjectIds }) => {
    if (homeProjectId !== projectId || closedAt !== null || !isTitleProvisional || agent || linkedProjectIds.length) return false;
    if (drafts[id] || briefs[id]) return false;
    const belongsToDiscussion = (item: { discussionId: string }) => item.discussionId === id;
    return ![runs, codeComments, decisions, ideas.links, designs.revisions, implementations, briefWork.drafts, briefWork.revisions].some((items) => items.some(belongsToDiscussion));
  });
}

function Blank({ workspace, coreStopped, onNewProject, onProjects }: { workspace: WorkspaceSnapshot | undefined; coreStopped: boolean; onNewProject: () => void; onProjects: () => void }) {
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
