import { lstat } from "node:fs/promises";
import { maxImageBytes, shortPath, type FileContent, type FolderContents, type PathPlace, type RunnerFileProblem } from "@octave/contracts";
import { RunnerRuntimeError, type CommandRunner, type RemotePath, type RemoteRefusal } from "../runners/command.ts";
import type { DiscussionLaunches, DiscussionRunners } from "../runners/discussions.ts";
import { UnwritableFile } from "../runners/receive-file.ts";
import { describeContent, maxTextBytes } from "./files.ts";
import { imageTypeOf } from "./image.ts";
import { maxFolderEntries } from "./places.ts";

type Problem = { type: "runner-problem"; problem: RunnerFileProblem };
export type FetchedFile = { path: string; identity: string } | { problem: RunnerFileProblem } | { isCancelled: true } | { isUnwritable: true };

/** A reply can show many images at once, and the agents use the same connection. */
const maxPictures = 3;

/**
 * The files of a session on its runner, as they are there now. Everything is asked for when a person opens it, and nothing of it is
 * kept. Which paths belong to the session is only decided on the runner.
 */
export class RunnerFiles {
  readonly #launches: Pick<DiscussionLaunches, "placeOf">;
  readonly #runners: DiscussionRunners | undefined;
  readonly #stop: AbortSignal;
  /** By the file on this Mac. */
  readonly #transfers = new Map<string, AbortController>();
  #pictures = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(launches: Pick<DiscussionLaunches, "placeOf">, runners: DiscussionRunners | undefined, stop: AbortSignal) {
    this.#launches = launches;
    this.#runners = runners;
    this.#stop = stop;
  }

  async #ask<Answer extends object>(discussionId: string, ask: (host: CommandRunner, session: string) => Promise<Answer | RemoteRefusal> | undefined): Promise<Answer | RemoteRefusal> {
    try {
      const place = this.#launches.placeOf(discussionId);
      const host = place && (await this.#runners?.resolve(place));
      return (host && (await ask(host, place.session))) ?? { problem: "offline" };
    } catch (error) {
      // Any other failure looks the same from here: no answer that can be trusted.
      return { problem: error instanceof RunnerRuntimeError && error.issue.problem === "not-mounted" ? "not-mounted" : "offline" };
    }
  }

  async locate(discussionId: string, target: RemotePath): Promise<PathPlace> {
    const place = await this.#ask(discussionId, (host, session) => host.look?.(session, "place", target));
    if ("problem" in place) return { status: "runner-problem", problem: place.problem };
    return { status: "found", kind: place.kind, path: place.path, shown: shortPath(place.path, place.home), isOutside: false };
  }

  async folder(discussionId: string, target: RemotePath): Promise<FolderContents> {
    const found = await this.#ask(discussionId, (host, session) => host.look?.(session, "folder", target, maxFolderEntries));
    if ("problem" in found) return { status: "runner-problem", problem: found.problem };
    const { compare } = new Intl.Collator("en");
    return { status: "loaded", files: found.files.sort(compare), folders: found.folders.sort(compare), omitted: found.omitted };
  }

  async preview(discussionId: string, target: RemotePath): Promise<FileContent | Problem> {
    const read = (limit: number) => this.#ask(discussionId, (host, session) => host.look?.(session, "content", target, limit));
    let found = await read(maxTextBytes);
    // Only a picture may be larger than text, so nothing else has to cross the network to be refused here.
    if (!("problem" in found) && found.bytes === undefined && found.size <= maxImageBytes && imageTypeOf(Buffer.from(found.head, "base64"))) found = await read(maxImageBytes);
    if ("problem" in found) return { type: "runner-problem", problem: found.problem };
    return describeContent("100644", found.size, found.bytes === undefined ? undefined : Buffer.from(found.bytes, "base64")).content;
  }

  /** For an image that came into view by itself. What a person opens never waits behind these. */
  async picture(discussionId: string, target: RemotePath) {
    if (this.#pictures < maxPictures) this.#pictures++;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      return await this.preview(discussionId, target);
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#pictures--;
    }
  }

  part(discussionId: string, target: RemotePath, range: { offset: number; limit: number }) {
    return this.#ask(discussionId, (host, session) => host.look?.(session, "part", target, range.limit, range.offset));
  }

  /** Puts the whole file at `to`, which whoever asked deletes in any case. */
  async fetch(discussionId: string, target: RemotePath, to: string): Promise<FetchedFile> {
    const transfer = new AbortController();
    this.#transfers.set(to, transfer);
    const signal = AbortSignal.any([transfer.signal, this.#stop]);
    try {
      let isUnwritable = false;
      const fetched = await this.#ask(discussionId, (host, session) => host.fetchFile?.(session, target, to, signal).catch((error: unknown) => {
        isUnwritable = error instanceof UnwritableFile;
        throw error;
      }));
      if (signal.aborted) return { isCancelled: true };
      if (isUnwritable) return { isUnwritable: true };
      if ("problem" in fetched) return fetched;
      const { dev, ino, ctimeNs } = await lstat(to, { bigint: true });
      return { path: to, identity: [dev, ino, ctimeNs].join(":") };
    } finally {
      this.#transfers.delete(to);
    }
  }

  cancel(to: string) {
    this.#transfers.get(to)?.abort();
  }
}
