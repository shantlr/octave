import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { WorktreeError } from "./errors.ts";

/**
 * creating    recorded, and maybe not finished
 * ready       handed out
 * restoring   the person asked for the checkout again, and maybe not finished
 * removing    the person asked for cleanup, and maybe not finished
 * removed     the checkout is gone. The branch stays until its merged work has waited long enough
 * discarded   the work was given up, and the checkout and the branch are gone. A branch of this name belongs to somebody else now
 */
export type RecordState = "creating" | "ready" | "restoring" | "removing" | "removed" | "discarded";

export interface ImplementationKey {
  repositoryId: string;
  implementationId: string;
}

export interface WorktreeRecord extends ImplementationKey {
  commonDir: string;
  /** Tells a repository that was cloned again at the same path. */
  repositoryInode: string;
  /** Random. Marks the branch and Git's private folder as made for this record. */
  token: string;
  baseRef: string;
  base: string;
  branch: string;
  path: string;
  /** Null until the folder is known to be ours. */
  inode: string | null;
  /** The same for Git's folder of the worktree. Set when a removal starts, because Git can be stopped after it deleted the token. */
  gitInode: string | null;
  state: RecordState;
  /** Stays when a process ends without a release. */
  writer: string | null;
}

const version = 1;
const schema = `
  CREATE TABLE repositories (
    id TEXT PRIMARY KEY,
    commonDir TEXT NOT NULL,
    inode TEXT NOT NULL,
    UNIQUE (commonDir, inode)
  ) STRICT;
  CREATE TABLE worktrees (
    repositoryId TEXT NOT NULL REFERENCES repositories(id),
    implementationId TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    baseRef TEXT NOT NULL,
    base TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    inode TEXT,
    gitInode TEXT,
    state TEXT NOT NULL,
    writer TEXT,
    createdAt TEXT NOT NULL,
    PRIMARY KEY (repositoryId, implementationId),
    UNIQUE (repositoryId, branch)
  ) STRICT;
  PRAGMA user_version = ${version};
`;
const select = `
  SELECT repositoryId, implementationId, commonDir, r.inode AS repositoryInode, token, baseRef, base, branch, path, w.inode, gitInode, state, writer
  FROM worktrees w JOIN repositories r ON r.id = w.repositoryId`;

/** Every change is on disk when its call returns, so Git never runs ahead of the records. */
export class Records {
  readonly #db: DatabaseSync;

  constructor(folder: string, timeout = 5000) {
    const path = join(folder, "records.db");
    try {
      this.#db = new DatabaseSync(path, { timeout });
      chmodSync(path, 0o600);
      this.#db.exec("PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA foreign_keys = ON");
      this.#transaction(() => {
        const found = this.#db.prepare("PRAGMA user_version").get()?.["user_version"];
        if (found === 0) this.#db.exec(schema);
        else if (found !== version) throw new WorktreeError("records-newer", "These worktree records come from a newer Octave. Open them with that version.");
      });
    } catch (error) {
      if (error instanceof WorktreeError) throw error;
      // The low byte is SQLite's main code: 5 and 6 are locks, 11 and 26 are damage.
      const code = ((error as { errcode?: number }).errcode ?? 0) & 0xff;
      if (code === 5 || code === 6) throw new WorktreeError("busy", "Another Octave is using the worktree records. Try again.", { cause: error });
      // An old backup forgets newer checkouts, so it is only the advice when nothing else helps.
      const advice = code === 11 || code === 26 ? "The file is damaged. Restore it from a backup." : "Check that the disk has space and that you may write there, then try again.";
      throw new WorktreeError("records-unreadable", `Octave cannot open its worktree records in ${folder}. ${advice} No checkout was touched.`, { cause: error });
    }
  }

  find({ repositoryId, implementationId }: ImplementationKey) {
    return this.#db.prepare(`${select} WHERE repositoryId = ? AND implementationId = ?`).get(repositoryId, implementationId) as WorktreeRecord | undefined;
  }

  all() {
    return this.#db.prepare(`${select} ORDER BY w.createdAt, implementationId`).all() as unknown as WorktreeRecord[];
  }

  /** The ID that this repository already has. */
  repositoryIdOf(commonDir: string, inode: string) {
    return this.#db.prepare("SELECT id FROM repositories WHERE commonDir = ? AND inode = ?").get(commonDir, inode)?.["id"] as string | undefined;
  }

  /** One repository has one ID, and one ID has one repository. A new repository at an old place needs a new ID. */
  checkRepository(id: string, commonDir: string, inode: string) {
    const known = this.#db.prepare("SELECT id, commonDir, inode FROM repositories WHERE id = ? OR (commonDir = ? AND inode = ?)").all(id, commonDir, inode);
    for (const repository of known) {
      if (repository["id"] !== id) throw new WorktreeError("repository-mismatch", "This repository is already known under another repository ID. Use that ID.");
      if (repository["commonDir"] !== commonDir) throw new WorktreeError("repository-mismatch", `This repository ID belongs to ${repository["commonDir"]}. Select that repository, or use a new ID.`);
      if (repository["inode"] !== inode) throw replacedRepository(commonDir);
    }
  }

  add(record: WorktreeRecord) {
    this.#transaction(() => {
      // Another ID can have taken the repository since the first check.
      this.checkRepository(record.repositoryId, record.commonDir, record.repositoryInode);
      this.#db.prepare("INSERT OR IGNORE INTO repositories (id, commonDir, inode) VALUES (?, ?, ?)").run(record.repositoryId, record.commonDir, record.repositoryInode);
      this.#db
        .prepare("INSERT INTO worktrees (repositoryId, implementationId, token, baseRef, base, branch, path, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(record.repositoryId, record.implementationId, record.token, record.baseRef, record.base, record.branch, record.path, record.state, new Date().toISOString());
    });
  }

  /** Writes only what changed, because the caller's copy of the rest can be old. */
  update(record: WorktreeRecord, changes: Partial<Pick<WorktreeRecord, "state" | "inode" | "gitInode" | "writer">>): WorktreeRecord {
    const columns = Object.keys(changes).map((column) => `${column} = ?`);
    this.#db.prepare(`UPDATE worktrees SET ${columns.join(", ")} WHERE token = ?`).run(...Object.values(changes), record.token);
    return { ...record, ...changes };
  }

  /** The person's repository came back from a backup. */
  acceptRepository({ repositoryId, commonDir }: WorktreeRecord, inode: string) {
    this.#db.prepare("UPDATE repositories SET inode = ? WHERE id = ? AND commonDir = ?").run(inode, repositoryId, commonDir);
  }

  /** Only for a record that never made anything. */
  forget(record: WorktreeRecord) {
    this.#db.prepare("DELETE FROM worktrees WHERE token = ?").run(record.token);
  }

  close() {
    this.#db.close();
  }

  #transaction(work: () => void) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}

export function replacedRepository(commonDir: string) {
  return new WorktreeError("repository-replaced", `Another folder is now at ${commonDir}. If it is your repository from a backup, use accept-repository. Otherwise put the original back, or use a new repository ID.`);
}

/**
 * Locks between processes. The operating system releases them when a process ends in any way, so a crash leaves nothing to clean up.
 * Node has no file locks of its own. SQLite has them, and these databases stay empty.
 */
export class Locks {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = join(folder, "locks");
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
  }

  /** Returns undefined when somebody else holds the lock. */
  tryAcquire(name: string): (() => void) | undefined {
    const db = new DatabaseSync(join(this.#folder, `${name}.db`), { timeout: 0 });
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      db.close();
      if ((error as { errcode?: number }).errcode === 5) return undefined;
      throw error;
    }
    return () => db.close();
  }

  async acquire(name: string, timeoutMs: number): Promise<() => void> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const release = this.tryAcquire(name);
      if (release) return release;
      if (Date.now() >= end) throw new WorktreeError("busy", "Another worktree operation of this repository is still running. Try again when it has finished.");
      await sleep(20);
    }
  }
}
