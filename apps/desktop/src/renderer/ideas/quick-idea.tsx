import type { Project } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { Select } from "../select.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { useDraft, useWorkspaceStore } from "../workspace.ts";
import { useIdeaAttachments } from "./attachments.tsx";
import type { IdeasControl } from "./use-ideas.ts";

interface QuickIdeaProps {
  projects: Project[];
  /** The project that is on screen. */
  initialProjectId: string;
  /** Where to say that the idea is saved. `null` outside of discussions. */
  discussionId: string | null;
  control: IdeasControl;
  coreStopped: boolean;
  onClose: () => void;
}

/** Writes down a new idea without leaving the page. Until it is submitted, the text is the draft of its project. */
export function QuickIdea({ projects, initialProjectId, discussionId, control, coreStopped, onClose }: QuickIdeaProps) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [isSaving, setIsSaving] = useState(false);
  const hasLeft = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = useDraft({ type: "idea", projectId });
  const isBlank = draft.text.trim() === "";
  const changeDraft = useWorkspaceStore((state) => state.changeDraft);
  const attachments = useIdeaAttachments({
    place: `draft of ${projectId}`,
    text: draft.text,
    disabled: coreStopped || isSaving,
    field,
    onEdit: draft.edit,
    onAdd: async (change) => {
      await changeDraft({ type: "idea", projectId }, change);
      return true;
    },
  });
  const content = useRef<HTMLDivElement>(null);
  useShortcuts(content, [attachments.shortcut]);
  const hasFailed = control.notice?.hasFailed === true && control.notice.projectId === projectId;

  // The dialog has opened by now. Its first control is the project.
  useLayoutEffect(() => field.current!.focus(), []);
  useEffect(() => {
    const { value } = field.current!;
    field.current!.setSelectionRange(value.length, value.length);
    field.current!.scrollTop = field.current!.scrollHeight;
  }, [projectId, draft.isLoaded]);

  /** Spaces and empty lines alone are no draft. */
  const tidy = () => {
    if (isBlank && draft.text !== "") draft.edit("");
  };
  const leave = () => {
    hasLeft.current = true;
    tidy();
    onClose();
  };
  const submit = async () => {
    setIsSaving(true);
    const isSaved = await control.capture(projectId, draft.text, discussionId);
    setIsSaving(false);
    // Another dialog can be open by now.
    if (isSaved && !hasLeft.current) leave();
  };

  return (
    <Dialog label="New idea" className="quick-idea" onClose={leave}>
      <div ref={content} {...attachments.events}>
      <div className="quick-idea-top">
        <Icon name="idea" />
        New idea <span>in</span>
        <Select
          compact={{}}
          label="Project"
          options={projects.map(({ id, name }) => ({ value: id, label: name }))}
          value={projectId}
          disabled={isSaving}
          onChange={(next) => {
            tidy();
            setProjectId(next);
          }}
        />
      </div>
      <textarea
        ref={field}
        className="quick-idea-text"
        aria-label="New idea"
        placeholder="What would you like to come back to?"
        maxLength={attachments.maxLength}
        readOnly={coreStopped || isSaving}
        value={attachments.body}
        onChange={({ target }) => attachments.edit(target.value)}
      />
      <div className="quick-idea-files">{attachments.list}</div>
      <footer>
        {attachments.button}
        {hasFailed || draft.problem ? (
          <span role="alert">{hasFailed ? "Your idea is not saved. Try again." : draft.problem}</span>
        ) : (
          <span>Paste or drop files</span>
        )}
        <SubmitButton type="button" disabled={coreStopped || isSaving || isBlank || attachments.isImporting} onClick={submit}>
          Save idea
        </SubmitButton>
      </footer>
      </div>
    </Dialog>
  );
}
