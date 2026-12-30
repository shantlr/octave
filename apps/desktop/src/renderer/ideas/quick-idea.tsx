import { maxMessageLength, type Project } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { Select } from "../select.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useDraft } from "../workspace.ts";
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
        maxLength={maxMessageLength}
        readOnly={coreStopped || isSaving}
        value={draft.text}
        onChange={({ target }) => draft.edit(target.value)}
      />
      <footer>
        {hasFailed || draft.problem ? (
          <span role="alert">{hasFailed ? "Your idea is not saved. Try again." : draft.problem}</span>
        ) : (
          <span role="status">{isBlank ? "" : "Esc keeps your draft"}</span>
        )}
        <SubmitButton type="button" disabled={coreStopped || isSaving || isBlank} onClick={() => void submit()}>
          Save idea
        </SubmitButton>
      </footer>
    </Dialog>
  );
}
