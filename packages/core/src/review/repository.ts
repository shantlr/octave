import { splitLines, type ChangedFile, type ChangedFileStatus, type CodeComment, type CodeCommentState, type FileContent, type LineCounts, type RepositoryChanges, type ReviewBase, type ReviewFile, type ReviewNotice } from "@octave/contracts";
import { join } from "node:path";
import { describeContent, maxImageBytes, maxTextBytes, WorkingTree, type KnownVersions, type WorkingFile } from "./files.ts";
import { blobId, git, gitPaths, gitText, inspectRepository, lineConversion, readBlobs, readSettings, splitNul, verifyRepository, type GitOptions, type RepositorySettings } from "./git.ts";
import { countWorkingLines } from "./snapshot.ts";
import { findRenames, type RenameSide } from "./renames.ts";

/** Beyond this, a list of changes is a generated folder rather than something a person reads. */
const maxFiles = 3000;
const parallelReads = 16;
/** Of deleted or new files whose lines are compared to find renames. Beyond it, only files with the same content are recognized. */
const maxRenameBytes = 32 * 1024 * 1024;

interface TreeFile {
  mode: string;
  id: string;
}

/** A commit and its files. */
interface Tree {
  commit: string | null;
  files: ReadonlyMap<string, TreeFile>;
}

interface Change {
  path: string;
  oldPath: string | null;
  status: ChangedFileStatus;
  version: string;
  before: TreeFile | undefined;
  /** The staged version differs from the one in the working tree. */
  isPartlyStaged: boolean;
  /** Git gives this file its own line endings, so other ones on the disk are no change. */
  convertsLines: boolean;
}

const isGitlink = (file: TreeFile | undefined) => file?.mode === "160000";

/** One checkout. Everything here only reads, and it looks at the disk again for each question. */
export class Repository {
  readonly root: string;
  readonly #signal: AbortSignal;
  /** File versions of the last look, by path. */
  readonly #versions: KnownVersions = new Map();
  /** Of blobs, by their ID. */
  readonly #sizes = new Map<string, number>();
  /** Finding renames is slow, and mostly nothing has changed since the last look. */
  #renames: { key: string; found: Promise<Map<string, string>> } | undefined;
  /** A commit never changes, so its list of files is read once. */
  #original: Tree | undefined;
  /** What the files are compared with. Without it, that is HEAD. */
  readonly #base: ReviewBase | undefined;
  /** What was in the working tree at some time, instead of a commit. Then the index says nothing about a change. */
  readonly #isSnapshot: boolean;
  #lines: { key: string; counted: Promise<LineCounts | undefined> } | undefined;

  constructor(root: string, signal: AbortSignal, base?: ReviewBase, { isSnapshot = false } = {}) {
    this.root = root;
    this.#base = base;
    this.#isSnapshot = isSnapshot;
    this.#signal = signal;
  }

  // Only the first automatic read may use the list. Manual refreshes always rescan.
  #listing: { id: string; head: string | null; files: Change[]; twins: Set<string>; tree: WorkingTree } | undefined;

  async changes(limit = maxFiles, listingId?: string): Promise<Omit<RepositoryChanges, "files"> & { files: Omit<ChangedFile, "viewed">[] }> {
    const { head, files, omitted, branch, twins, tree } = await this.#look(limit);
    if (listingId) this.#listing = { id: listingId, head, files, twins, tree };
    return { head, base: this.#base ?? null, branch, omitted, files: files.map(({ path, oldPath, status, version }) => ({ path, oldPath, status, version })) };
  }

  /**
   * The changes with the number of their lines. That needs the content of all of them, so it is only counted again when one is different.
   * The first answer does not wait for it, because somebody waits for the list. The next look has the numbers.
   */
  async countedChanges(listingId?: string): ReturnType<Repository["changes"]> {
    const changes = await this.changes(undefined, listingId);
    const isFirst = this.#lines === undefined;
    const base = this.#base?.commit ?? changes.head;
    if (base === null) return changes;
    const key = JSON.stringify([base, changes.omitted, changes.files]);
    if (this.#lines?.key !== key) {
      // Nothing else depends on the numbers. The next look tries again.
      const counted = countWorkingLines(this.root, base, this.#signal).catch(() => void (this.#lines?.key === key && (this.#lines = undefined)));
      this.#lines = { key, counted };
    }
    if (isFirst) return changes;
    const lines = await this.#lines.counted;
    return { ...changes, ...(lines && { lines }) };
  }

  /** Undefined when the file is like the original. */
  async file(path: string, listingId?: string): Promise<Omit<ReviewFile, "isViewed"> | undefined> {
    const listing = this.#listing;
    if (listing && listing.id === listingId) {
      this.#listing = undefined;
      const change = listing.files.find((file) => file.path === path);
      if (change) {
        const options = await this.#prepare();
        if (listing.head === await this.#readHead(options)) {
          const file = await this.#readChange(change, listing.head, listing.tree, options, listing.twins);
          if (file.version === change.version) return file;
        }
      }
    }
    const { head, files, tree, options, twins } = await this.#look(maxFiles, path);
    const change = files.find((file) => file.path === path);
    return change && this.#readChange(change, head, tree, options, twins);
  }

  async #readChange(change: Change, head: string | null, tree: WorkingTree, options: RepositorySettings, twins: Set<string>) {
    const { path } = change;
    const maxBytes = isImageName(path) ? maxImageBytes : maxTextBytes;
    const [before, work] = await Promise.all([this.#blob(change.before, options, maxBytes), this.#readWork(tree, path, change.before, options, { withBytes: true, maxBytes, hasTwin: twins.has(path) })]);
    const after = describeWork(work);
    // Read a moment after the list, so the version comes from what is shown.
    const version = versionOf(change.before, work);
    return {
      path,
      oldPath: change.oldPath,
      status: change.status,
      version,
      head,
      base: this.#base?.commit ?? null,
      original: { ...before.content, version: change.before?.id ?? null },
      current: { ...after.content, version: work.type === "file" ? work.version : null },
      notices: noticesOf(change, before, after, work),
    };
  }

  /** Compares comments with what is on disk now. In the order of the comments. */
  async check(comments: readonly CodeComment[]): Promise<CodeCommentState[]> {
    const options = await this.#prepare();
    const original = comments.some(({ side }) => side === "original") ? await this.#readTree(this.#base?.commit ?? (await this.#readHead(options)), options) : undefined;
    return eachOf(comments, (comment) => this.#checkOne(comment, original, options));
  }

  async #checkOne({ path, side, start, end, excerpt, revision }: CodeComment, original: Tree | undefined, options: GitOptions): Promise<CodeCommentState> {
    let version: string;
    let content: FileContent;
    if (side === "original") {
      const file = original?.files.get(path);
      if (!file || isGitlink(file)) return "unavailable";
      version = file.id;
      if (version === revision.version) return "current";
      content = (await this.#blob(file, options)).content;
    } else {
      const work = await new WorkingTree(this.root, revision.version.length, this.#versions).read(path, { withBytes: true });
      if (work.type !== "file") return "unavailable";
      version = work.version;
      if (version === revision.version) return "current";
      content = describeWork(work).content;
    }
    if (content.type !== "text" && content.type !== "link") return "lines-changed";
    return splitLines(content.text).slice(start - 1, end).join("\n") === excerpt ? "file-changed" : "lines-changed";
  }

  /** Git has to be asked first which programs it must not start. */
  async #prepare(): Promise<RepositorySettings> {
    await verifyRepository(this.root, this.#signal);
    return readSettings(this.root, this.#signal);
  }

  /**
   * Compares the working tree with HEAD, or with the commit that an implementation started from. Git only names the files that could differ, from its index and without reading them.
   * Their content is compared here, because Git would run the filters of the repository for that.
   * `wanted` is looked at even when the list is too long to have it.
   */
  async #look(limit = maxFiles, wanted?: string) {
    const options = await this.#prepare();
    const head = await this.#readHead(options);
    const original = await this.#readTree(this.#base?.commit ?? head, options);
    const stagedSince = (commit: string) => gitPaths(this.root, ["diff-index", "--cached", "--name-only", "--no-renames", "--ignore-submodules=dirty", "-z", commit], options);
    const [branch, staged, touched, conflicted, untracked, stagedSinceHead] = await Promise.all([
      gitText(this.root, ["symbolic-ref", "--quiet", "--short", "HEAD"], options),
      // Without a commit, everything in the index is new.
      original.commit === null ? gitPaths(this.root, ["ls-files", "--cached", "-z"], options) : stagedSince(original.commit),
      gitPaths(this.root, ["diff-files", "--name-only", "--ignore-submodules=dirty", "-z"], options),
      gitPaths(this.root, ["diff-files", "--name-only", "--diff-filter=U", "--ignore-submodules=dirty", "-z"], options),
      gitPaths(this.root, ["ls-files", "--others", "--exclude-standard", "-z"], options),
      // What was committed since the base is in the index as well, but nobody staged it.
      original.commit !== null && head !== null && original.commit !== head ? stagedSince(head) : undefined,
    ]);
    const inIndex = new Set(staged);
    const isStaged = new Set(stagedSinceHead ?? staged);
    const inWork = new Set(touched);
    const conflicts = new Set(conflicted);
    // Another repository inside of this one ends with a slash.
    const others = untracked.map((path) => path.replace(/\/$/, "")).sort();
    // A generated folder that nobody ignored must not push out what a person changed.
    const all = [...new Set([...[...staged, ...touched].sort(), ...others])];
    const paths = [...new Set([...all.slice(0, limit), ...all.filter((path) => path === wanted)])].sort();
    const names = Map.groupBy(all, (path) => path.toLowerCase());
    const twins = new Set([...names.values()].flatMap((same) => (same.length > 1 ? same : [])));
    // Only what is in the list is looked at again.
    const listed = new Set(paths);
    for (const path of this.#versions.keys()) if (!listed.has(path)) this.#versions.delete(path);

    const idLength = original.commit?.length ?? 40;
    const tree = new WorkingTree(this.root, idLength, this.#versions);
    const works = await eachOf(paths, (path) => this.#readWork(tree, path, original.files.get(path), options, { hasTwin: twins.has(path) }));
    const conversions = await this.#conversionsOf(paths, works, original, options);

    const found = paths.flatMap((path, index): Change[] => {
      const work = works[index]!;
      const before = original.files.get(path);
      const change = { path, oldPath: null, before, version: versionOf(before, work), isPartlyStaged: !this.#isSnapshot && isStaged.has(path) && inWork.has(path), convertsLines: conversions.has(path) };
      if (conflicts.has(path)) return [{ ...change, status: "conflicted", isPartlyStaged: false }];
      if (work.type === "unavailable") return [{ ...change, status: "unavailable" }];
      const isSame = work.type === "absent" ? before === undefined : before !== undefined && before.mode === work.mode && (before.id === work.version || (change.convertsLines && before.id === work.converted?.version));
      if (isSame) return inIndex.has(path) && !this.#isSnapshot ? [{ ...change, status: "index-only", isPartlyStaged: false }] : [];
      return [{ ...change, status: work.type === "absent" ? "deleted" : before ? "changed" : "new" }];
    });
    return { head, branch: branch ?? null, tree, options, twins, omitted: Math.max(0, all.length - limit), files: await this.#joinRenames(found, tree, idLength, options) };
  }

  async #readWork(tree: WorkingTree, path: string, before: TreeFile | undefined, options: RepositorySettings, { withBytes = false, maxBytes = maxTextBytes, hasTwin = false } = {}): Promise<WorkingFile> {
    const work = await tree.read(path, { withBytes, maxBytes, hasTwin, sizeBefore: async () => before && (await this.#size(before, options)) });
    if (work.type === "file" && work.mode !== "120000" && !options.tracksMode) return { ...work, mode: before?.mode === "100755" ? "100755" : "100644" };
    if (work.type !== "unavailable" || work.reason !== "repository") return work;
    // A folder took the place of a file. What is in it has entries of its own.
    if (before && !isGitlink(before)) return { type: "absent" };
    const commit = await this.#commitIn(join(this.root, path));
    return { ...work, ...(commit !== undefined && { commit }) };
  }

  /** What a repository inside of this one has checked out. Without its own `.git`, Git would answer for the outer one. */
  async #commitIn(folder: string) {
    const inner = await inspectRepository(folder, this.#signal).catch(() => undefined);
    if (inner?.status !== "found" || inner.path !== folder) return undefined;
    return gitText(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { signal: this.#signal }).catch(() => undefined);
  }

  /** Files whose line endings Git replaces by its own. Only those with CRLF are asked for. */
  async #conversionsOf(paths: readonly string[], works: readonly WorkingFile[], original: Tree, options: RepositorySettings) {
    const candidates = new Map(paths.flatMap((path, index) => {
      const work = works[index]!;
      return work.type === "file" && work.converted && original.files.has(path) ? [[path, work.converted] as const] : [];
    }));
    const rules = await lineConversion(this.root, [...candidates.keys()], options);
    return new Set([...candidates].flatMap(([path, { looksLikeText }]) => (rules.get(path) === "always" || (rules.get(path) === "auto" && looksLikeText) ? [path] : [])));
  }

  async #joinRenames(changes: Change[], tree: WorkingTree, idLength: number, options: GitOptions) {
    const sideOf = ({ path, before, version }: Change): RenameSide => ({ path, version: before?.id ?? version.slice(version.lastIndexOf("-") + 1) });
    const deleted = changes.filter(({ status, before }) => status === "deleted" && !isGitlink(before));
    const added = changes.filter(({ status }) => status === "new");
    if (deleted.length === 0 || added.length === 0) return changes;
    const byPath = new Map(changes.map((change) => [change.path, change]));
    const [from, to] = [deleted.map(sideOf), added.map(sideOf)];
    const key = JSON.stringify([from, to]);
    if (this.#renames?.key !== key) {
      const found = findRenames(from, to, blobId(new Uint8Array(), idLength), (sides, isDeleted) => {
        const files = sides.map(({ path }) => byPath.get(path)!);
        return isDeleted ? this.#textsInOriginal(files, options) : this.#textsInWork(files, tree);
      });
      this.#renames = { key, found };
      // The next look tries again.
      found.catch(() => this.#renames?.found === found && (this.#renames = undefined));
    }
    const renames = await this.#renames!.found;
    const old = new Set(renames.values());
    return changes.flatMap((change) => {
      if (old.has(change.path)) return [];
      const oldPath = renames.get(change.path);
      if (oldPath === undefined) return [change];
      const { before } = byPath.get(oldPath)!;
      return [{ ...change, oldPath, before, status: "renamed" as const, version: `${before!.mode}-${before!.id}${change.version.slice(change.version.indexOf(".."))}` }];
    });
  }

  async #textsInOriginal(files: readonly Change[], options: GitOptions) {
    const blobs = await readBlobs(this.root, files.map(({ before }) => before!.id), maxTextBytes, maxRenameBytes, options);
    return files.map(({ before }) => {
      const bytes = blobs.get(before!.id);
      return bytes && textOf(describeContent(before!.mode, bytes.length, bytes).content);
    });
  }

  async #textsInWork(files: readonly Change[], tree: WorkingTree) {
    const texts: (string | undefined)[] = [];
    let total = 0;
    for (const { path } of files) {
      const work = total < maxRenameBytes ? await tree.read(path, { withBytes: true }) : undefined;
      if (work?.type === "file") total += work.bytes?.length ?? 0;
      texts.push(work && textOf(describeWork(work).content));
    }
    return texts;
  }

  async #readHead(options: GitOptions) {
    return (await gitText(this.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], options)) ?? null;
  }

  async #readTree(commit: string | null, options: GitOptions): Promise<Tree> {
    if (this.#original?.commit === commit) return this.#original;
    const files = new Map<string, TreeFile>();
    if (commit !== null) {
      for (const line of splitNul(await git(this.root, ["ls-tree", "-r", "-z", "--full-tree", commit], options))) {
        const tab = line.indexOf("\t");
        const [mode, , id] = line.slice(0, tab).split(" ");
        files.set(line.slice(tab + 1), { mode: mode!, id: id! });
      }
    }
    return (this.#original = { commit, files });
  }

  async #size({ id }: TreeFile, options: GitOptions) {
    const known = this.#sizes.get(id);
    if (known !== undefined) return known;
    const size = Number(await gitText(this.root, ["cat-file", "-s", id], options).catch(() => undefined));
    if (Number.isSafeInteger(size)) this.#sizes.set(id, size);
    return Number.isSafeInteger(size) ? size : undefined;
  }

  async #blob(file: TreeFile | undefined, options: GitOptions, maxBytes = maxTextBytes): Promise<{ content: FileContent; isUtf8: boolean }> {
    if (!file) return { content: { type: "absent" }, isUtf8: true };
    if (isGitlink(file)) return { content: { type: "unavailable", reason: "repository" }, isUtf8: true };
    const missing = { content: { type: "unavailable", reason: "missing-object" }, isUtf8: true } as const;
    const size = await this.#size(file, options);
    if (size === undefined) return missing;
    if (size > maxBytes) return describeContent(file.mode, size, undefined);
    const bytes = await git(this.root, ["cat-file", "blob", file.id], options).catch(() => undefined);
    return bytes ? describeContent(file.mode, size, bytes) : missing;
  }
}

function describeWork(work: WorkingFile): { content: FileContent; isUtf8: boolean } {
  if (work.type === "file") return describeContent(work.mode, work.size, work.bytes);
  return { content: work.type === "unavailable" ? { type: "unavailable", reason: work.reason } : work, isUtf8: true };
}

/** Only these may be larger than a text. What they are is decided by their content. */
const isImageName = (path: string) => /\.(png|apng|jpe?g|gif|webp|avif|ico|bmp)$/i.test(path);

const textOf = (content: FileContent) => (content.type === "text" ? content.text : undefined);

function versionOf(before: TreeFile | undefined, work: WorkingFile) {
  const after = work.type === "file" ? `${work.mode}-${work.version}` : work.type === "absent" ? "absent" : `${work.reason}${work.commit ? `-${work.commit}` : ""}`;
  return `${before ? `${before.mode}-${before.id}` : "absent"}..${after}`;
}

type Described = ReturnType<typeof describeWork>;

function noticesOf({ before: file, isPartlyStaged, convertsLines }: Change, before: Described, after: Described, work: WorkingFile): ReviewNotice[] {
  const notices: ReviewNotice[] = [];
  if (isPartlyStaged) notices.push("partly-staged");
  if (file && work.type === "file" && file.mode !== work.mode) notices.push(file.mode === "120000" || work.mode === "120000" ? "type" : "mode");
  if (!before.isUtf8 || !after.isUtf8) notices.push("encoding");
  if (before.content.type === "text" && before.content.text.startsWith("version https://git-lfs.github.com/spec/")) notices.push("lfs-pointer");
  if (before.content.type === "text" && after.content.type === "text") {
    const [old, now] = [before.content.text, after.content.text];
    if (old !== "" && now !== "") {
      if (!convertsLines && old.includes("\r\n") !== now.includes("\r\n")) notices.push("line-endings");
      if (old.endsWith("\n") !== now.endsWith("\n")) notices.push("final-newline");
    }
  }
  return notices;
}

/** In the order of the items, but only some of them at the same time. */
async function eachOf<Item, Result>(items: readonly Item[], work: (item: Item) => Promise<Result>) {
  const results: Result[] = new Array(items.length);
  let next = 0;
  const take = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallelReads, items.length) }, take));
  return results;
}
