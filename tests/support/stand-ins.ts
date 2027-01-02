import { release, temporaryFolder } from "./lifetime.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BackendId, StandIns } from "../../packages/agent-acp/src/index.ts";
import { outageFile } from "../../packages/agent-acp/src/stand-in.ts";
import { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import { FakeCodex } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { listen, type Agent } from "../../packages/agent-acp/test/steering/listen.ts";
import { repositoryRoot } from "../../tools/launch.ts";

/**
 * Plays Claude Code and Codex for a whole Octave, below the real, pinned adapters. Every program that an adapter starts gets an
 * agent of its own, so two discussions can work at once. Contacts nobody.
 */
export class StandInAgents {
  readonly claudes: FakeClaude[] = [];
  readonly codexes: FakeCodex[] = [];
  /** Agents without an account. The adapters bring their own copy along, so this is all that they notice of a missing agent. */
  readonly signedOut = new Set<BackendId>();
  /** Agents whose next programs never say who is signed in, or work with a key. Can be changed at any time. */
  readonly silent = new Set<BackendId>();
  readonly withKey = new Set<BackendId>();
  #folder!: Awaited<ReturnType<typeof temporaryFolder>>;
  readonly #closers: (() => Promise<void>)[] = [];
  /** Hears of each new agent, to let it play by itself. */
  onAgent: ((agent: FakeClaude | FakeCodex) => void) | undefined;
  access!: StandIns & { mode: "stand-in" };

  async open() {
    // Socket paths must stay short even when the worktree has a long name.
    this.#folder = await temporaryFolder("sockets");
    try {
      return await this.#start();
    } catch (error) {
      await release([() => this.close()], [error]);
      throw error;
    }
  }

  async #start() {
    const home = join(this.#folder.root, "home");
    mkdirSync(home);
    const sockets = {
      "claude-code": await this.#listen("claude", () => this.#add(this.claudes, new FakeClaude())),
      codex: await this.#listen("codex", () => this.#add(this.codexes, new FakeCodex())),
    };
    this.access = { mode: "stand-in", bridge: join(repositoryRoot, "packages/agent-acp/test/steering/bridge.ts"), home, sockets };
    return this;
  }

  /** Puts the program where Octave looks for what the person installed. It is only looked at, and never started. */
  install(backendId: BackendId) {
    const folder = join(this.access.home, "bin");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, backendId === "codex" ? "codex" : "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }

  /** The Claude Code that got this message first. Others were only asked what they offer. */
  async claude(text: string | ((received: string) => boolean)) {
    const isIt = typeof text === "string" ? (received: string) => withoutNote(received).endsWith(text) : text;
    return until(() => this.claudes.find(({ received }) => received[0] && isIt(received[0].text)), `a Claude Code with ${text}`);
  }

  async codex(text: string | ((received: string) => boolean)) {
    const isIt = typeof text === "string" ? (received: string) => withoutNote(received).endsWith(text) : text;
    return until(() => this.codexes.find(({ starts }) => starts[0] && isIt(starts[0].text)), `a Codex with ${text}`);
  }

  /** Octave cannot reach the provider of this agent, while the computer stays online. */
  goOffline(backendId: BackendId) {
    writeFileSync(outageFile(this.access.home, backendId), "");
  }

  goOnline(backendId: BackendId) {
    rmSync(outageFile(this.access.home, backendId), { force: true });
  }

  async close() {
    await this.#folder.finish(this.#closers.splice(0));
  }

  #add<Played extends FakeClaude | FakeCodex>(list: Played[], agent: Played) {
    const backendId = agent instanceof FakeClaude ? "claude-code" : "codex";
    agent.isSignedIn = !this.signedOut.has(backendId);
    agent.isSilent = this.silent.has(backendId);
    agent.usesKey = this.withKey.has(backendId);
    list.push(agent);
    this.onAgent?.(agent);
    return agent;
  }

  async #listen(name: string, play: () => Agent) {
    const path = join(this.#folder.root, `${name}.sock`);
    this.#closers.push(await listen(path, play));
    return path;
  }
}

/** Without what Octave tells the agent above the message, such as how to split briefs. */
export const withoutContext = (text: string) => text.replace(/^(?:\[Octave context\] [^]*?\n\n)+/, "");

/** Without that, and without what stands below the message: how to reply, that agents may report about it, and that they prepare a message for a squash. */
export const withoutNote = (text: string) =>
  withoutContext(text).replace(/\s*\[Octave context\] (?:If you change files in this turn|Apply the Understanding)[^]*$/, "").replace(/\s*<octave-reference>[^<]*<\/octave-reference>$/, "");

async function until<Value>(find: () => Value | undefined, what: string) {
  const deadline = performance.now() + 15_000;
  for (;;) {
    const found = find();
    if (found) return found;
    if (performance.now() > deadline) throw new Error(`There is no ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
