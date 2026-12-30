import { randomUUID } from "node:crypto";
import type { AgentConnector, AgentRun, Survivor } from "../../src/agent.ts";
import { sampleCatalog } from "../../src/sample-catalog.ts";
import type { SteerableConnection, SteerableMessage } from "../../src/steering.ts";

/** One agent in a process of its own. It outlives the core that started it, as the desktop's do. */
export class Runner {
  readonly run: AgentRun;
  readonly said: SteerableMessage[] = [];
  /** Whoever listens at the moment. */
  listener: ((message: SteerableMessage) => void) | undefined;
  connections = 0;
  detachments = 0;
  isStopped = false;
  isOver = false;
  readonly over = Promise.withResolvers<"finished" | "gone">();
  readonly steers: string[] = [];

  constructor(run: AgentRun) {
    this.run = run;
  }

  say(message: Record<string, unknown> & { type: SteerableMessage["type"] }) {
    const numbered = { ...message, sequence: this.said.length + 1 } as SteerableMessage;
    this.said.push(numbered);
    this.listener?.(numbered);
  }

  /** Says its last words, and ends. */
  finish(text = "Done.") {
    this.say({ type: "text", text });
    this.end();
    this.say({ type: "completed" });
    this.over.resolve("finished");
  }

  /** Without another word. */
  die() {
    this.isOver = true;
    this.over.resolve("gone");
  }

  end() {
    this.isOver = true;
  }
}

/** All agents of a profile, over any number of starts of the core. */
export class Runners {
  readonly all: Runner[] = [];
  /** Connections that `resume` refuses, with the error that it throws. */
  readonly refused = new Map<string, unknown>();

  of(discussionId: string) {
    const runner = this.all.findLast(({ run }) => run.discussionId === discussionId);
    if (!runner) throw new Error("No agent was started there");
    return runner;
  }

  startedIn(discussionId: string) {
    return this.all.filter(({ run }) => run.discussionId === discussionId).length;
  }

  /** What one start of the core sees of them. */
  connector(more: Partial<AgentConnector> = {}): AgentConnector {
    const find = (connectionId: string) => this.all.find(({ run }) => run.connectionId === connectionId);
    return {
      catalog: sampleCatalog,
      onCatalogChange() {},
      restoreCatalog() {},
      refreshCatalog() {},
      offersTool: () => true,
      connect: () => {
        throw new Error("Every agent here takes messages");
      },
      resume: (connectionId) => {
        const runner = find(connectionId);
        if (this.refused.has(connectionId)) throw this.refused.get(connectionId);
        if (!runner || (runner.isOver && runner.said.length === 0)) return undefined;
        const { resume: _, tool: _tool, historyTools: _history, coordinationTool: _coordination, studioTool: _studio, ...run } = runner.run;
        return { ...run };
      },
      survivor: (connectionId): Survivor | undefined => {
        const runner = find(connectionId);
        if (!runner) return undefined;
        return { ended: runner.over.promise, cancel: () => (runner.isStopped = true), close: () => {} };
      },
      connectSteerable: (run, receive): SteerableConnection => {
        const connectionId = run.connectionId ?? randomUUID();
        let runner = find(connectionId);
        if (!run.resume) this.all.push((runner = new Runner({ ...run, connectionId })));
        const current = runner!;
        current.connections += 1;
        Object.assign(current.run, { historyTools: run.historyTools, tool: run.tool, coordinationTool: run.coordinationTool, studioTool: run.studioTool });
        const ended = Promise.withResolvers<void>();
        current.listener = receive;
        void current.over.promise.then(() => ended.resolve());
        // As a journal is read, a moment later.
        const { resume } = run;
        if (resume) queueMicrotask(() => {
          for (const message of [...current.said]) {
            if (current.listener !== receive) return;
            if ("sequence" in message && message.sequence <= resume.sequence) resume.restore(message);
            else receive(message);
          }
        });
        return {
          source: "sample",
          ended: ended.promise,
          pendingSteers: [],
          answer() {},
          cancel: () => {
            current.isStopped = true;
          },
          steer: (_id, text) => void current.steers.push(text),
          close: () => {
            if (current.listener === receive) current.listener = undefined;
            current.end();
            current.over.resolve("finished");
          },
          detach: () => {
            current.detachments += 1;
            if (current.listener === receive) current.listener = undefined;
            ended.resolve();
          },
        };
      },
      ...more,
    };
  }
}
