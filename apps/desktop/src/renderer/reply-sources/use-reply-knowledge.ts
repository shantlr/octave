import type { ReplyKnowledge } from "@octave/contracts";
import { useEffect, useMemo, useState } from "react";

export type KnowledgeByReply = ReadonlyMap<string, ReplyKnowledge>;

const none: KnowledgeByReply = new Map();

/** What Octave has on record for the replies of the discussion on screen. The chips and their pane read the same answer. Never asks an agent. */
export function useReplyKnowledge(discussionId: string | undefined, memoryVersion: number): KnowledgeByReply {
  const [loaded, setLoaded] = useState<{ discussionId: string; replies: ReplyKnowledge[] }>();
  useEffect(() => {
    if (discussionId === undefined) return;
    let isCurrent = true;
    // After a failure, the last answer stays until the next change.
    void window.octave.memory.getReplies(discussionId).then((replies) => isCurrent && setLoaded(replies.length ? { discussionId, replies } : undefined), () => {});
    return () => {
      isCurrent = false;
    };
  }, [discussionId, memoryVersion]);
  return useMemo(() => (loaded && loaded.discussionId === discussionId ? new Map(loaded.replies.map((reply) => [reply.runId, reply])) : none), [loaded, discussionId]);
}
