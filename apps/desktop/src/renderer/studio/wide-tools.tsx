import { isLive } from "@octave/contracts";
import { useId, useRef } from "react";
import { Icon } from "../controls.tsx";
import { useRuns } from "../conversation/selectors.ts";
import { sendKey } from "../shortcuts.ts";
import { Popover } from "../ui/popover.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { DesignCommentChips, StudioLineChips } from "./comment-chips.tsx";
import type { ScreenProps } from "./studio-parts.tsx";
import { useExpandKey } from "./use-expand-key.ts";
import type { StudioControl } from "./use-studio.ts";

/** What someone would miss of the conversation while the expanded Studio hides it. */
function useSignal(control: StudioControl, discussionId: string) {
  const threadId = control.threadOf(discussionId);
  const runs = useRuns(threadId);
  // Between the end of a reply and its last message, the agent can still go on.
  const isSettling = useWorkspaceStore((state) => state.workspace!.steers.some((steer) => steer.discussionId === threadId && steer.status === "pending"));
  const live = runs.find(({ status }) => isLive(status));
  if (live?.status === "waiting") return { mark: "news", title: "The agent needs your answer" };
  if (live || isSettling) return { mark: "working", title: "The agent is working" };
  const last = runs.at(-1);
  if (!last || !(threadId in control.heard) || control.heard[threadId] === last.id) return undefined;
  return { mark: "news", title: last.status === "completed" ? "There is a new reply" : "The last reply ended early" };
}

/** Leads back to the conversation. Without the expanded Studio, that is in sight already. */
export function ConversationButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  const signal = useSignal(control, discussionId);
  const { hint, keys } = useExpandKey(discussionId);
  if (!control.isWide(discussionId)) return null;
  return (
    <button type="button" className="outline talk-button" title={`${signal?.title ?? "Back to the conversation"}${hint}`} aria-keyshortcuts={keys} onClick={() => control.talk(discussionId)}>
      Conversation{signal && <span className={signal.mark === "working" ? "working" : "news"} aria-hidden />}
    </button>
  );
}

/** Everything that waits in the expanded Studio, which has no message with chips. `shortcut` is off while another button on screen has it. */
export function SendWaiting({ discussionId, control, disabled, waiting, shortcut = true }: Pick<ScreenProps, "discussionId" | "control" | "disabled" | "waiting"> & { shortcut?: boolean }) {
  const revisions = useWorkspaceStore((state) => state.workspace!.designs.revisions);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  if (!control.isWide(discussionId) || waiting.count === 0) return null;
  const { comments, lines, count } = waiting;
  return (
    <div className="send-waiting" role="group" aria-label="Not sent yet">
      <SubmitButton type="button" className="outline" shortcut={shortcut} disabled={disabled} title={`Send your answers, notes and comments (${sendKey})`} onClick={() => void control.send(discussionId)}>
        Send <b>{count}</b>
      </SubmitButton>
      <button type="button" className="outline" aria-label="Show what is not sent yet" title="Show what is not sent yet" popoverTarget={id}><Icon name="down" small /></button>
      <Popover id={id} ref={list} className="popover waiting-list" role="dialog" aria-label="Not sent yet" onClick={({ target }) => {
        // It leads to a place on the map, which the list would cover.
        if ((target as Element).closest("li > button:first-child")) list.current?.hidePopover();
      }}>
        {comments.length + lines.length > 0 ? (
          <ul>
            <DesignCommentChips comments={comments} revisions={revisions} control={control} disabled={disabled} />
            <StudioLineChips lines={lines} discussionId={discussionId} control={control} disabled={disabled} />
          </ul>
        ) : <p>Your note is being saved.</p>}
      </Popover>
    </div>
  );
}
