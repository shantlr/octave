import { entriesOf } from "../conversation/selectors.ts";
import { useWorkspaceStore } from "../workspace.ts";

/** One line of what the agent said last, while the Studio covers the conversation. */
export function LatestReply({ discussionId, onOpen }: { discussionId: string; onOpen: () => void }) {
  const text = useWorkspaceStore((state) => entriesOf(discussionId)(state).findLast((entry) => entry.role === "agent" && entry.text.trim() !== "")?.text);
  return (
    <button type="button" className="latest-reply" title="Open the conversation" onClick={onOpen}>
      <b>Latest reply</b><span>{text?.replace(/[#*`>_]+/g, "").replace(/\s+/g, " ").trim().slice(0, 300) ?? "Nothing yet"}</span>
    </button>
  );
}
