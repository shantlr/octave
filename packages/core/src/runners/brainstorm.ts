import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { CommandRunner, SharedFiles } from "./command.ts";

function allowed(name: string) {
  const parts = name.split("/");
  return parts.length >= 2 && parts.length <= 12 && !parts.some(p => !p || p.startsWith(".") || p === "node_modules" || p.includes("\0")) &&
    (parts[0] === "studio" || /^brief\/(brief|thread-[\w-]+)\.md$/.test(name));
}

function inventory(root: string) {
  if (!lstatSync(root).isDirectory()) throw Error("Invalid discussion workspace");
  const files: SharedFiles = {};
  let remaining = 32_000_000;
  let count = 0;
  function walk(dir: string) {
    const path = join(root, dir);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory()) throw Error("Invalid discussion directory");
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const name = dir + "/" + entry.name;
      if (!allowed(name)) continue;
      if (entry.isDirectory()) walk(name);
      else {
        const file = join(root, name);
        const info = lstatSync(file);
        if (!info.isFile() || info.nlink !== 1 || ++count > 2048 || (remaining -= info.size) < 0) throw Error("Unsupported discussion files");
        files[name] = readFileSync(file, "base64");
      }
    }
  }
  walk("brief");
  walk("studio");
  return files;
}

const equal = (a: SharedFiles, b: SharedFiles) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);

function directory(root: string, name: string) {
  let path = root;
  for (const part of name.split("/")) {
    path = join(path, part);
    if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw Error("Invalid discussion folder");
  }
  return path;
}

function combine(temp: string, local: string, base: string, remote: string) {
  const names = [local, base, remote].map((data, i) => {
    const file = join(temp, String(i));
    writeFileSync(file, Buffer.from(data, "base64"));
    return file;
  });
  const result = spawnSync("git", ["merge-file", "-p", ...names], { cwd: temp, timeout: 5000, maxBuffer: 32_000_000 });
  return result.status === 0 ? result.stdout.toString("base64") : undefined;
}

function preserve(root: string, name: string, versions: (string | undefined)[]) {
  const id = createHash("sha256").update(JSON.stringify([name, ...versions])).digest("hex");
  const parent = directory(root, "sync-conflicts");
  const path = join(parent, id);
  if (lstatSync(path, { throwIfNoEntry: false })) return;
  const temp = mkdtempSync(join(parent, ".saving-"));
  writeFileSync(join(temp, "path.txt"), name);
  versions.forEach((value, i) => {
    const side = ["Mac", "Shared", "VPS"][i]!;
    if (value === undefined) writeFileSync(join(temp, side + ".deleted"), "");
    else writeFileSync(join(temp, side), Buffer.from(value, "base64"));
  });
  renameSync(temp, path);
}

/**
 * Synchronize only at a turn boundary. The last common version survives either side going offline. `mayBeNew`: the checkout can have
 * been made again, and then an empty one gets everything from here. Undefined when it is not wanted any more.
 */
export async function syncBrainstorm(db: DatabaseSync, host: Pick<CommandRunner, "brainstorm">, session: string, root: string, current: () => boolean, mayBeNew = false) {
  if (!host.brainstorm) throw Error("Missing workspace support");
  const remote = await host.brainstorm(session);
  if (!current()) return undefined;
  if (!remote || Object.keys(remote).some(k => !allowed(k))) throw Error("Invalid remote workspace");
  const row = db.prepare("SELECT files FROM brainstorm_sync WHERE session=?").get(session);
  const isNew = mayBeNew && Object.keys(remote).length === 0;
  const base: SharedFiles = row && !isNew ? JSON.parse(String(row.files)) : {};
  const local = inventory(root);
  const next = { ...local };
  const upload = { ...remote };
  const conflicts: string[] = [];
  const temp = mkdtempSync(join(directory(root, ".tmp"), "sync-"));
  try {
    for (const name of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
      const left = local[name], right = remote[name], old = base[name];
      let value: string | undefined;
      if (left === right || right === old) value = left;
      else if (left === old) value = right;
      else {
        if (left !== undefined && old !== undefined && right !== undefined) value = combine(temp, left, old, right);
        if (value === undefined) {
          preserve(root, name, [left, old, right]);
          conflicts.push(name);
          continue;
        }
      }
      for (const files of [base, next, upload]) {
        if (value === undefined) delete files[name];
        else files[name] = value;
      }
    }
    if (!equal(remote, upload)) {
      const updated = await host.brainstorm(session, { expected: remote, next: upload });
      if (!current()) return undefined;
      if (!updated || !equal(upload, updated)) throw Error("Remote files changed during sync");
    }
    if (!equal(local, inventory(root))) throw Error("Local files changed during sync");
    for (const name of new Set([...Object.keys(local), ...Object.keys(next)])) {
      if (local[name] === next[name]) continue;
      const path = join(root, name);
      directory(root, dirname(name));
      if (next[name] === undefined) unlinkSync(path);
      else {
        const stage = join(temp, "ready");
        writeFileSync(stage, Buffer.from(next[name], "base64"));
        renameSync(stage, path);
      }
    }
    db.prepare("INSERT OR REPLACE INTO brainstorm_sync VALUES(?,?)").run(session, JSON.stringify(base));
    return { conflicts, remote: upload };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
