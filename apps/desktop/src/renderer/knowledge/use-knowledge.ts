import { useWorkspaceStore } from "../workspace.ts";
import { draftOf, useEntryIds, useRuns, useSelectedReplies } from "../conversation/selectors.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import type { AgentDefault, Discussion, KnowledgeEdit, KnowledgeItem, KnowledgePreview, KnowledgeRef, MemoryResults } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { withReplies } from "../conversation/selected-replies.ts";
import { messageOf } from "../draft-message.ts";
import type { DiscussionPanes } from "../panes.ts";
import { editProblems, receiptOf } from "./words.ts";

/** A correction that is being written. It belongs to the version on screen when it was started. */
export interface Correction extends KnowledgeRef {
  /** The same item can be on screen more than once. */
  place: string;
  text: string;
}

/** What outlives the pane, until the window reloads. */
export function useKnowledge(panes: DiscussionPanes) {
  const [corrections, setCorrections] = useState<Readonly<Record<string, Correction | undefined>>>({});
  const [paneWidth, setPaneWidth] = useState<number>();
  return {
    toggle: (discussionId: string) => panes.toggle(discussionId, "knowledge"),
    correctionOf: (discussionId: string) => corrections[discussionId],
    setCorrection: (discussionId: string, correction: Correction | undefined) => setCorrections((current) => ({ ...current, [discussionId]: correction })),
    paneWidth,
    /** shortcut: forgotten with the window, unlike the other panes. The table for it belongs to the storage of knowledge. */
    savePaneWidth: async (width: number) => setPaneWidth(width),
  };
}

export type KnowledgeControl = ReturnType<typeof useKnowledge>;

/** While someone types, one question at the end is enough. Any other change shows at once, so nobody acts on what was. */
const pause = 250;

interface PreviewOptions {
  discussion: Discussion;
  workspace: Pick<WorkspaceData, "comments" | "codeComments" | "decisions">;
  agent: AgentDefault;
  memoryVersion: number;
  disabled: boolean;
}

type Rejection = Extract<MemoryResults["memory.preview"], { status: "rejected" }>;

/** Reads from the core what the next message would bring along. Never asks an agent. */
export function usePreview({ discussion, workspace, agent, memoryVersion, disabled }: PreviewOptions) {
  const { id } = discussion;
  const [preview, setPreview] = useState<KnowledgePreview>();
  const [problem, setProblem] = useState<Rejection | "failed">();
  const [look, setLook] = useState(0);
  const ids = useEntryIds(id);
  const draft = useWorkspaceStore(draftOf(id));
  const replies = useSelectedReplies(id);
  const text = messageOf(workspace, ids, id, withReplies(replies, draft));
  const last = useRuns(id).at(-1);
  const lastText = useRef(text);

  useEffect(() => {
    if (disabled) return;
    let isCurrent = true;
    const load = () =>
      window.octave.memory.preview(id, text, agent).then(
        (result) => {
          if (!isCurrent) return;
          setProblem(result.status === "loaded" ? undefined : result);
          if (result.status === "loaded") setPreview(result.preview);
        },
        () => isCurrent && setProblem("failed"),
      );
    const timer = setTimeout(() => void load(), lastText.current === text ? 0 : pause);
    lastText.current = text;
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [id, text, agent?.backendId, discussion, workspace.decisions, last?.id, last?.status, memoryVersion, disabled, look]);

  return { preview, problem, reload: () => setLook((current) => current + 1) };
}

export interface Notice {
  text: string;
  isProblem: boolean;
  /** `revision` is the one that the change made, if it made one. */
  undo?: { id: string; edit: KnowledgeEdit; revision: number | undefined } | undefined;
  /** What was asked for in full. */
  requested?: string[];
}

/** Changes knowledge, and says what happened. */
export function useEdits({ discussionId, preview, projects, reload }: { discussionId: string; preview: KnowledgePreview | undefined; projects: WorkspaceData["projects"]; reload: () => void }) {
  const [notice, setNotice] = useState<Notice>();
  const [isSaving, setIsSaving] = useState(false);
  const save = async (item: KnowledgeItem, edit: KnowledgeEdit, revision = item.revision) => {
    if (!preview || isSaving) return false;
    setIsSaving(true);
    const result = await window.octave.memory.edit(discussionId, preview.version, { id: item.id, revision }, edit).catch(() => undefined);
    setIsSaving(false);
    reload();
    if (result?.status !== "accepted") {
      setNotice({ text: result ? editProblems[result.reason] : "The change was not saved. Try again.", isProblem: true });
      return false;
    }
    const { text, undo } = receiptOf(edit, item, projects);
    setNotice({ text, isProblem: false, undo: undo && { id: item.id, edit: undo, revision: edit.action === "correct" ? revision + 1 : undefined } });
    return true;
  };
  const request = async (ids: string[], isWanted: boolean) => {
    setIsSaving(true);
    const result = await window.octave.memory.request(discussionId, ids, isWanted).catch(() => undefined);
    setIsSaving(false);
    reload();
    if (result?.status !== "accepted") return setNotice({ text: "The change was not saved. Try again.", isProblem: true });
    const one = ids.length === 1;
    setNotice(isWanted ? { text: `${one ? "This goes" : "These go"} out in full with your message.`, isProblem: false, requested: ids } : { text: "Only the title goes out.", isProblem: false });
  };
  /** The item as the change left it. Once it has changed again, an undo would take back that instead. */
  const undone = notice?.undo && [...(preview?.used ?? []), ...(preview?.related ?? [])].map(({ item }) => item).concat(preview?.excluded ?? [], preview?.topics.flatMap(({ more }) => more.flatMap(({ items }) => items)) ?? []).find(({ id, revision }) => id === notice.undo!.id && revision === (notice.undo!.revision ?? revision));
  const asked = notice?.requested;
  return {
    notice,
    dismiss: () => setNotice(undefined),
    isSaving,
    save,
    request,
    undo: undone && notice?.undo ? () => save(undone, notice.undo!.edit) : asked ? () => request(asked, false) : undefined,
  };
}
