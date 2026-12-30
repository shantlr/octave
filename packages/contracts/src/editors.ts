import type { CommandReader } from "./ideas.ts";

/** Opening a repository or a worktree in an editor of this computer. The page names what to open and in which editor, and never a folder or a program. */

/** In the order in which Octave picks one while nobody has chosen. */
export const editorIds = ["vscode", "cursor", "windsurf", "zed", "sublime-text", "intellij-idea", "webstorm", "android-studio", "xcode"] as const;
export type EditorId = (typeof editorIds)[number];

export interface Editor {
  id: EditorId;
  name: string;
}

export interface EditorSettings {
  /** The supported ones on this computer. */
  installed: Editor[];
  /** What the actions name and open. A chosen one stays, also when it is gone. `null` when nothing is chosen or installed. */
  current: Editor | null;
  /** The home folder, so the page can show paths in short. */
  home: string;
}

export type FolderTarget =
  /** The person's own folder. */
  | { type: "repository"; projectId: string; repositoryId: string }
  /** The worktree of an implementation. */
  | { type: "worktree"; discussionId: string; repositoryId: string };

export type OpenFolderProblem = "editor-missing" | "editor-failed" | "folder-missing" | "worktree-unavailable";
export type OpenFolderResult = { status: "opened" } | { status: "refused"; reason: OpenFolderProblem; /** For the person. */ message: string };

export type EditorCommand =
  | { type: "editor.look" }
  | { type: "editor.choose"; editorId: EditorId }
  /** `editorId` is the one that the button named, so no other one opens when the settings have changed since. */
  | { type: "editor.open"; editorId: EditorId; target: FolderTarget };

export interface EditorResults {
  /** `null` where Octave cannot open editors. */
  "editor.look": EditorSettings | null;
  "editor.choose": EditorSettings | null;
  "editor.open": OpenFolderResult;
}

export interface EditorsBridge {
  look(): Promise<EditorSettings | null>;
  choose(editorId: EditorId): Promise<EditorSettings | null>;
  open(target: FolderTarget, editorId: EditorId): Promise<OpenFolderResult>;
}

/** The main process asks the core for the folder of a repository. A page cannot. */
export interface RepositoryPlaceQuestion {
  type: "repository.place";
  projectId: string;
  repositoryId: string;
}
/** `null` when the repository is not part of the project any more. */
export type RepositoryPlaceAnswer = { name: string; path: string } | null;

export const isEditorId = (value: unknown): value is EditorId => editorIds.some((id) => id === value);

export const shortPath = (path: string, home: string) => (path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

/** Undefined when the command belongs to another part of Octave. */
export function parseEditorCommand(input: Record<string, unknown>, read: CommandReader): EditorCommand | undefined {
  const editorId = () => (isEditorId(input["editorId"]) ? input["editorId"] : read.refuse("Invalid editor"));
  switch (input["type"]) {
    case "editor.look":
      read.fields();
      return { type: "editor.look" };
    case "editor.choose":
      read.fields("editorId");
      return { type: "editor.choose", editorId: editorId() };
    case "editor.open":
      read.fields("editorId", "target");
      return { type: "editor.open", editorId: editorId(), target: parseTarget(input["target"], read) };
    default:
      return undefined;
  }
}

function parseTarget(value: unknown, read: CommandReader): FolderTarget {
  const { type, projectId, discussionId, repositoryId } = read.object(value, "type", "projectId", "discussionId", "repositoryId");
  if (type === "repository" && discussionId === undefined) return { type, projectId: read.id(projectId, "projectId"), repositoryId: read.id(repositoryId, "repositoryId") };
  if (type === "worktree" && projectId === undefined) return { type, discussionId: read.id(discussionId, "discussionId"), repositoryId: read.id(repositoryId, "repositoryId") };
  return read.refuse("Invalid folder");
}
