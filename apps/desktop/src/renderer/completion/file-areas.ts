export interface FileArea {
  /** At most the first two folders of the paths. Empty for files at the root of the repository. */
  name: string;
  files: { path: string; folder: string; name: string }[];
}

/** By part of the repository, in the order of the names. What lies at the root comes last. Each file has the rest of its path. */
export function areasOf(paths: readonly string[]): FileArea[] {
  const areas = new Map<string, FileArea>();
  for (const path of paths.toSorted()) {
    // Git names a repository inside of this one as a folder, with a slash at its end.
    const folders = path.replace(/\/$/, "").split("/").slice(0, -1);
    const name = folders.slice(0, 2).join("/");
    const folder = folders.slice(2).map((part) => `${part}/`).join("");
    const area = areas.get(name) ?? { name, files: [] };
    area.files.push({ path, folder, name: path.slice(name ? name.length + 1 + folder.length : 0) });
    areas.set(name, area);
  }
  return [...areas.values()].sort((one, other) => Number(!one.name) - Number(!other.name) || (one.name < other.name ? -1 : 1));
}
