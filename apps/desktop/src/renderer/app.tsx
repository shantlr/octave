import { emptyBrief, resolveAgent, sidebarWidths, type InstanceSummary, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Conversation } from "./conversation.tsx";
import { DialogPresence } from "./controls.tsx";
import { DecisionDialog, type DecisionDraft } from "./decision.tsx";
import { Handoff } from "./handoff.tsx";
import { LinksDialog, ProjectEditor } from "./project-editor.tsx";
import { Settings, type SettingsPage } from "./settings.tsx";
import { Sidebar } from "./sidebar.tsx";
import { useWorkspace } from "./workspace.ts";

/** One dialog at a time. */
type Panel =
  | { type: "settings"; page: SettingsPage }
  /** Without a project, a new one is created. */
  | { type: "project"; project?: Project; returnTo?: SettingsPage }
  | { type: "links" }
  | { type: "handoff" }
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
  const { workspace, selectedId, unread, coreStopped } = state;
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

  if (!isReady) return null;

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
    setProblem(isDone ? "" : result.reason === "run-active" ? "The agent is still working. Stop it before you close the discussion." : "That change was not saved. Try again.");
    return isDone;
  };

  const newDiscussion = async (projectId: string) => {
    const unused = workspace && findUnused(workspace, projectId);
    if (unused) return showNew(unused.id);
    const discussionId = `discussion-${crypto.randomUUID()}`;
    if (await attempt(() => window.octave.createDiscussion(discussionId, projectId))) showNew(discussionId);
  };
  const reopen = async (discussionId: string) => {
    if (!(await attempt(() => window.octave.reopenDiscussion(discussionId)))) return;
    if (workspace?.older[discussionId] === undefined) {
      const result = await window.octave.getHistory(discussionId, null).catch(() => undefined);
      if (result?.status === "loaded") dispatch({ type: "history", discussionId, page: result.page });
    }
    select(discussionId);
    close();
  };
  const saveProject = async (project: Project) => {
    if (panel?.type === "project" && panel.project) {
      if (!(await attempt(() => window.octave.updateProject(project)))) return false;
      setPanel(panel.returnTo && { type: "settings", page: panel.returnTo });
      return true;
    }
    const discussionId = `discussion-${crypto.randomUUID()}`;
    if (!(await attempt(() => window.octave.createProject(project, discussionId)))) return false;
    showNew(discussionId);
    return true;
  };

  const discussion = workspace?.discussions.find(({ id }) => id === selectedId);
  const project = workspace?.projects.find(({ id }) => id === discussion?.homeProjectId);

  return (
    <div className="app">
      <Sidebar
        initialWidth={workspace?.sidebarWidth ?? sidebarWidths.initial}
        instance={instance}
        workspace={workspace}
        selectedId={selectedId}
        unread={unread}
        coreStopped={coreStopped}
        onSelect={select}
        onNewProject={() => setPanel({ type: "project" })}
        onNewDiscussion={(projectId) => void newDiscussion(projectId)}
        onSettings={(page) => setPanel({ type: "settings", page })}
        onEditProject={(edited) => setPanel({ type: "project", project: edited })}
      />
      {workspace && discussion && project ? (
        <Conversation
          key={discussion.id}
          discussion={discussion}
          agent={resolveAgent(workspace.defaultAgent, project, discussion)}
          projectAgent={resolveAgent(workspace.defaultAgent, project, { agent: null })}
          workspace={workspace}
          coreStopped={coreStopped}
          isNew={discussion.id === createdId}
          problem={problem}
          onDraft={(text) => dispatch({ type: "draft", discussionId: discussion.id, text })}
          onDraftSent={(text) => dispatch({ type: "draft-sent", discussionId: discussion.id, text })}
          onHistory={(page) => dispatch({ type: "history", discussionId: discussion.id, page })}
          onRename={(title) => void attempt(() => window.octave.renameDiscussion(discussion.id, title))}
          onClose={() => void attempt(() => window.octave.closeDiscussion(discussion.id))}
          onLinks={() => setPanel({ type: "links" })}
          onHandoff={() => setPanel({ type: "handoff" })}
        />
      ) : (
        <Blank workspace={workspace} coreStopped={coreStopped} onNewProject={() => setPanel({ type: "project" })} onProjects={() => setPanel({ type: "settings", page: { section: "projects" } })} />
      )}

      {opened.map(({ id, panel, isLeaving }) => (
        <DialogPresence key={id} isLeaving={isLeaving} onGone={() => setOpened((current) => current.filter((entry) => entry.id !== id))}>
          {workspace && panel.type === "settings" && (
            <Settings
              page={panel.page}
              workspace={workspace}
              problem={problem}
              onPage={(page) => setPanel({ type: "settings", page })}
              onClose={close}
              onDefaultAgent={(agent) => void attempt(() => window.octave.saveDefaultAgent(agent))}
              onNewProject={() => setPanel({ type: "project" })}
              onEditProject={(edited) => setPanel({ type: "project", project: edited, returnTo: panel.page })}
              onNewDiscussion={(projectId) => void newDiscussion(projectId)}
              onOpen={(discussionId) => {
                select(discussionId);
                close();
              }}
              onReopen={(discussionId) => void reopen(discussionId)}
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
              onSave={async (projectIds) => {
                if (await attempt(() => window.octave.linkDiscussion(discussion.id, projectIds))) close();
              }}
              onClose={close}
            />
          )}
          {workspace && discussion && panel.type === "handoff" && (
            <Handoff
              discussion={discussion}
              workspace={workspace}
              brief={workspace.briefs[discussion.id] ?? emptyBrief}
              onBrief={(brief) => dispatch({ type: "brief", discussionId: discussion.id, brief })}
              onDecide={(decision) => {
                setProblem("");
                setPanel({ type: "decision", decision });
              }}
              onClose={close}
            />
          )}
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

/** An empty discussion that is already there, so repeated clicks do not fill the sidebar. */
function findUnused({ discussions, runs, drafts }: WorkspaceSnapshot, projectId: string) {
  return discussions.find(
    ({ id, homeProjectId, closedAt, title }) => homeProjectId === projectId && closedAt === null && title === "New discussion" && !drafts[id] && !runs.some(({ discussionId }) => discussionId === id),
  );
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
