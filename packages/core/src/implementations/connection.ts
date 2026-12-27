import type { AgentConnection, AgentWorkspace } from "../agent.ts";
import type { SteerableConnection, SteerableMessage } from "../steering.ts";

/** A checkout that nobody else writes to. */
export interface OpenedWorkspace {
  workspace: AgentWorkspace;
  /** Follows the program, so everything it started is known when it ends. */
  follow: (connection: AgentConnection) => void;
  /** The agent was told to end. The checkout is free once nothing of it is left. */
  release: (connection?: AgentConnection) => void;
}

interface Options {
  initialMode: boolean | undefined;
  open: () => Promise<OpenedWorkspace>;
  connect: (workspace: AgentWorkspace, onMessage: (message: SteerableMessage) => void) => AgentConnection;
  onConnected: (connection: AgentConnection) => void;
  onMessage: (message: SteerableMessage) => void;
}

type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : never;

/**
 * A connection for an agent that works in a checkout. The checkout is looked at first, which takes a moment, and nothing starts
 * when it cannot be used. What a person writes or stops until then is kept here.
 */
export function connectInWorkspace({ initialMode, open, connect, onConnected, onMessage }: Options): SteerableConnection {
  let inner: AgentConnection | undefined;
  let opened: OpenedWorkspace | undefined;
  /** No agent was started, and none will be. */
  let isOver = false;
  let sequence = 0;
  const waiting = new Map<string, string>();
  const send = (message: Unnumbered<SteerableMessage>) => onMessage({ ...message, sequence: ++sequence } as SteerableMessage);
  const giveBack = () => {
    for (const submissionId of [...waiting.keys()]) {
      waiting.delete(submissionId);
      send({ type: "steer-returned", submissionId });
    }
  };
  const fail = (code: "workspace-unavailable" | "start-failed") => {
    if (isOver) return;
    isOver = true;
    giveBack();
    send({ type: "failed", code, isUnsent: true });
  };
  const steer = (submissionId: string, text: string) => {
    if (inner && "steer" in inner) (inner as SteerableConnection).steer(submissionId, text);
    else throw new Error("This agent takes no messages while it works");
  };

  const start = async () => {
    try {
      opened = await open();
    } catch {
      return fail("workspace-unavailable");
    }
    if (isOver) return opened.release();
    try {
      inner = connect(initialMode ? { ...opened.workspace, autoPermissions: true } : opened.workspace, onMessage);
    } catch {
      opened.release();
      return fail("start-failed");
    }
    opened.follow(inner);
    onConnected(inner);
    const messages = [...waiting];
    waiting.clear();
    for (const [submissionId, text] of messages) {
      try {
        steer(submissionId, text);
      } catch {
        // Without a verdict, its owner calls it uncertain at the end.
      }
    }
  };
  void start();

  return {
    get detach() { return inner?.detach; },
    setAutoPermissions: async (auto) => {
      if (inner) return inner.setAutoPermissions?.(auto) ?? false;
      initialMode = auto;
      return !isOver;
    },
    answer: (requestId, decision) => inner?.answer(requestId, decision),
    cancel: () => {
      if (inner) return inner.cancel();
      if (isOver) return;
      isOver = true;
      giveBack();
      send({ type: "cancelled", isUnsent: true });
    },
    close: () => {
      if (inner) {
        inner.close();
        opened?.release(inner);
        opened = undefined;
        return;
      }
      isOver = true;
      giveBack();
    },
    steer: (submissionId, text) => {
      if (inner) return steer(submissionId, text);
      if (isOver) return send({ type: "steer-returned", submissionId });
      waiting.set(submissionId, text);
    },
    get pendingSteers() {
      return inner ? ((inner as Partial<SteerableConnection>).pendingSteers ?? []) : [...waiting.keys()];
    },
  };
}

