import { processes, sensitive } from "./diagnostics.ts";

/**
 * The programs that the sandbox of Claude Code can let out. macOS ignores the case of a name. A part of a longer name is none of
 * them, as in top.ts, src/top/a.ts, margin-top or top:0.
 */
const inspectors = /(?<![\w.@]|[\w-]-)(?:ps|top|lsof)(?![\w.:/@-])/i;

/** Names a way to start another program, so a word in the script can be the name of one. */
const startsPrograms = {
  node: /child_process|spawn|\b(?:execa|zx|shelljs)\b/i,
  python: /subprocess|popen|\bpty\b|\bos\s*\.\s*(?:system|exec|spawn|posix_spawn|fork)|\bfrom\s+os\s+import|\bos\s+as\b|__import__|importlib|getattr/i,
  other: /`|\||\b(?:system\b(?!-ui)|exec|fork|spawn|popen|open|open3|qx|getline)/i,
};

/** Each of these only treats its arguments and its input as text, apart from the arguments in the pattern. */
const textPrograms = new Map<string, RegExp | undefined>([
  ...["[", "[[", ":", "basename", "break", "cat", "cd", "chmod", "cmp", "comm", "continue", "cp", "cut", "date", "diff", "dirname", "du", "echo", "egrep", "exit", "false",
    "fgrep", "file", "for", "grep", "head", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "nl", "printf", "pwd", "read", "readlink", "realpath", "rm", "rmdir", "sed", "seq",
    "set", "shasum", "sleep", "stat", "tail", "tee", "test", "touch", "tr", "true", "uniq", "wc",
  ].map((name) => [name, undefined] as const),
  ["find", /^-(?:exec|ok)/],
  ["rg", /^--(?:pre|hostname-bin)/],
  ["sort", /^--comp/],
]);
const scripts = new Map([
  ["node", startsPrograms.node], ["python", startsPrograms.python], ["python3", startsPrograms.python],
  ["tsx", startsPrograms.node], ["perl", startsPrograms.other], ["ruby", startsPrograms.other], ["awk", startsPrograms.other],
]);
/** Tools of a project. They take files, names of tests and settings. */
const projectTools = new Set(["esbuild", "eslint", "htmlhint", "html-validate", "jest", "oxlint", "playwright", "prettier", "stylelint", "svgo", "tsc", "vite", "vitest"]);
const packageManagers = new Set(["npm", "pnpm", "yarn"]);
const gitReads = new Set(["blame", "cat-file", "diff", "grep", "log", "ls-files", "ls-tree", "merge-base", "rev-parse", "show", "status"]);
const gitRuns = /^(?:-O|--open|--ext)/;

/** Words of the shell that a command can follow. */
const leading = new Set(["{", "}", "!", "if", "then", "elif", "else", "fi", "while", "until", "do", "done"]);
/** Programs take the name of another program from these. */
const programSettings = /PAGER|EDITOR|SHELL|ENV|OPTIONS|OPTS|^GIT_|^PATH$|^LESS|^IFS$/i;

/**
 * A plain `ps` or `top` that is not on the list of commands outside the sandbox of Claude Code. macOS starts neither of them in a
 * sandbox, so a question about it would be for nothing. The person is asked when the agent requests it outside.
 */
export const failsInSandbox = (command: string) => /^(?:\/(?:usr\/)?bin\/)?(?:ps|top)(?: [\w.,=+-]+)*$/.test(command) && !processes.has(command) && !sensitive.has(command);

/**
 * Whether a command could run `ps`, `top` or `lsof`. The words alone say little, because CSS has a `top` as well. This is only
 * false when every program in the command treats them as text. What it cannot read counts as true, so the person decides.
 */
export function mayInspectProcesses(command: string) {
  // The shell joins what quotes and backslashes separate.
  const joined = command.replace(/\\\n|['"\\]/g, "");
  // A script can write the end of a line like this.
  const separated = command.replace(/\\[nrt]/g, " ");
  if (![command, joined, separated].some((text) => inspectors.test(text))) return false;
  try {
    return !new ShellReader(command).read().every((words) => isText(words, command));
  } catch (error) {
    // The second one is a command with too many levels.
    if (error instanceof Unclear || error instanceof RangeError) return true;
    throw error;
  }
}

function isText(words: Word[], command: string) {
  let start = 0;
  while (start < words.length && leading.has(words[start]!.text) && !words[start]!.isQuoted) start++;
  for (; start < words.length; start++) {
    const setting = /^(\w+)\+?=/.exec(words[start]!.text);
    if (!setting) break;
    if (programSettings.test(setting[1]!)) return false;
  }
  const [program, ...rest] = words.slice(start);
  if (!program) return true;
  if (program.isDynamic) return false;
  const name = program.text.replace(/^\/(?:usr\/)?bin\//, "");
  const args = rest.map(({ text }) => text);
  // A value that is only known later could be one of the refused arguments, and so could a list in braces.
  const refuses = (pattern: RegExp) => rest.some(({ text, isDynamic }) => pattern.test(text) || (isDynamic && /^[-\0]/.test(text)) || /^-?\{.*,/.test(text));
  if (textPrograms.has(name)) {
    const refused = textPrograms.get(name);
    return !refused || !refuses(refused);
  }
  if (name === "git") {
    let index = 0;
    while (args[index] === "--no-pager" || args[index] === "-C") index += args[index] === "-C" ? 2 : 1;
    return gitReads.has(args[index] ?? "") && !refuses(gitRuns);
  }
  if (projectTools.has(name.replace(/^(?:\.\/)?node_modules\/\.bin\//, ""))) return true;
  if (name === "npx" || packageManagers.has(name)) return isPackageText(name, rest, command);
  const starts = scripts.get(name);
  return starts !== undefined && !starts.test(command);
}

/** What a package manager starts is a program of its own, or a script of the project whose arguments are text. */
function isPackageText(name: string, words: Word[], command: string): boolean {
  if (words.some(({ text }) => /^--(?:script-shell|shell|node-options)/.test(text))) return false;
  let index = 0;
  const option = () => words[index]?.text ?? "";
  if (name === "npx") {
    while (["-y", "--yes", "--no", "--no-install"].includes(option())) index++;
    return index < words.length && isText(words.slice(index), command);
  }
  for (;;) {
    if (["-C", "--dir", "--prefix", "--cwd", "-F", "--filter"].includes(option())) index += 2;
    else if (["-s", "--silent", "-r", "--recursive", "-w"].includes(option())) index++;
    else break;
  }
  if (["exec", "dlx", "x"].includes(option())) {
    index++;
    if (option() === "--") index++;
    return index < words.length && isText(words.slice(index), command);
  }
  if (option() === "run") index++;
  const script = words[index];
  // Without such a script, pnpm and yarn start the program of that name.
  return script !== undefined && !script.isDynamic && /^\w[\w:.-]*$/.test(script.text) && !inspectors.test(script.text) && !["create", "init", "node", "explore"].includes(script.text);
}

interface Word {
  text: string;
  /** Some of it is only known when the command runs. */
  isDynamic: boolean;
  isQuoted: boolean;
}
interface HereDocument {
  end: string;
  isLiteral: boolean;
  stripsTabs: boolean;
}
const dynamic = "\0";

class Unclear extends Error {}

/** Finds every simple command of a shell command, also in substitutions. It gives up on any syntax that it does not know. */
class ShellReader {
  readonly #source: string;
  readonly #commands: Word[][] = [];
  #at = 0;

  constructor(source: string) {
    // Both would make this read something else than the shell.
    if (/[\0\r]/.test(source)) throw new Unclear();
    this.#source = source;
  }

  read() {
    this.#list(false);
    return this.#commands;
  }

  /** Reads commands up to the end, or up to the parenthesis that closes them. */
  #list(isNested: boolean) {
    let words: Word[] = [];
    let depth = 0;
    const documents: HereDocument[] = [];
    const finish = () => {
      if (words.length > 0) this.#commands.push(words);
      words = [];
    };
    while (this.#at < this.#source.length) {
      const char = this.#source[this.#at]!;
      if (char === " " || char === "\t") this.#at++;
      else if (this.#take("\\\n")) continue;
      else if (char === "#") this.#at = this.#lineEnd();
      else if (char === "\n") {
        this.#at++;
        finish();
        for (const document of documents.splice(0)) this.#hereDocument(document);
      } else if (this.#take("<(") || this.#take(">(")) {
        this.#list(true);
        words.push({ text: dynamic, isDynamic: true, isQuoted: false });
      } else if (this.#take("<<<")) this.#target();
      else if (this.#take("<<")) {
        const stripsTabs = this.#take("-");
        const { text, isDynamic, isQuoted } = this.#target();
        if (isDynamic) throw new Unclear();
        documents.push({ end: text, isLiteral: isQuoted, stripsTabs });
      } else if (["&>>", "&>", ">>", ">&", ">|", "<&", "<>", ">", "<"].some((sign) => this.#take(sign))) this.#target();
      else if (char === ";" || char === "&" || char === "|") {
        this.#at++;
        finish();
      } else if (char === "(") {
        // Otherwise it is a function, a list or a pattern.
        if (words.some(({ text }) => !leading.has(text))) throw new Unclear();
        this.#at++;
        depth++;
        finish();
      } else if (char === ")") {
        this.#at++;
        finish();
        if (depth === 0) {
          if (!isNested || documents.length > 0) throw new Unclear();
          return;
        }
        depth--;
      } else {
        const word = this.#word();
        // The number of a file, as in 2>&1.
        if (!word.isQuoted && /^\d+$/.test(word.text) && /[<>]/.test(this.#source[this.#at] ?? "")) continue;
        words.push(word);
      }
    }
    finish();
    if (isNested || depth > 0 || documents.length > 0) throw new Unclear();
  }

  #take(text: string) {
    if (!this.#source.startsWith(text, this.#at)) return false;
    this.#at += text.length;
    return true;
  }

  #lineEnd() {
    const end = this.#source.indexOf("\n", this.#at);
    return end === -1 ? this.#source.length : end;
  }

  #target() {
    while (this.#take(" ") || this.#take("\t") || this.#take("\\\n"));
    if (this.#at >= this.#source.length || /[\n;&|<>()]/.test(this.#source[this.#at]!)) throw new Unclear();
    return this.#word();
  }

  #word(): Word {
    const word: Word = { text: "", isDynamic: false, isQuoted: false };
    const expand = () => {
      this.#expansion();
      word.text += dynamic;
      word.isDynamic = true;
    };
    while (this.#at < this.#source.length) {
      const char = this.#source[this.#at]!;
      if (/[\s;&|<>()]/.test(char)) {
        if (char === "(") throw new Unclear();
        break;
      }
      if (this.#take("\\\n")) continue;
      if (char === "\\") {
        word.isQuoted = true;
        word.text += this.#source[this.#at + 1] ?? "";
        this.#at += 2;
      } else if (char === "'") {
        const end = this.#source.indexOf("'", this.#at + 1);
        if (end === -1) throw new Unclear();
        word.isQuoted = true;
        word.text += this.#source.slice(this.#at + 1, end);
        this.#at = end + 1;
      } else if (char === '"') {
        word.isQuoted = true;
        this.#at++;
        while (!this.#take('"')) {
          const inner = this.#source[this.#at];
          if (inner === undefined) throw new Unclear();
          if (inner === "$" || inner === "`") expand();
          else if (inner === "\\") {
            const next = this.#source[this.#at + 1] ?? "";
            word.text += next === "\n" ? "" : /[$`"\\]/.test(next) ? next : inner + next;
            this.#at += 2;
          } else {
            word.text += inner;
            this.#at++;
          }
        }
      } else if (char === "$" || char === "`") {
        if (/^\$['"]/.test(this.#source.slice(this.#at, this.#at + 2))) throw new Unclear();
        expand();
      } else {
        word.text += char;
        this.#at++;
      }
    }
    return word;
  }

  /** Reads what follows a dollar sign, or a command in backquotes. */
  #expansion() {
    if (this.#take("`")) {
      let inner = "";
      while (!this.#take("`")) {
        const char = this.#source[this.#at];
        if (char === undefined) throw new Unclear();
        const next = this.#source[this.#at + 1] ?? "";
        const isEscape = char === "\\" && /[$`\\]/.test(next);
        inner += isEscape ? next : char;
        this.#at += isEscape ? 2 : 1;
      }
      this.#commands.push(...new ShellReader(inner).read());
      return;
    }
    if (this.#source.startsWith("$((", this.#at)) throw new Unclear();
    if (this.#take("$(")) return this.#list(true);
    const variable = /^\$(?:\{[\w:.,#%/*@-]+\}|\w+|[?#@*!$-])?/.exec(this.#source.slice(this.#at))![0];
    if (variable === "$" && /[{[]/.test(this.#source[this.#at + 1] ?? "")) throw new Unclear();
    this.#at += variable.length;
  }

  #hereDocument({ end, isLiteral, stripsTabs }: HereDocument) {
    const start = this.#at;
    while (this.#at < this.#source.length) {
      const lineStart = this.#at;
      const lineEnd = this.#lineEnd();
      const line = this.#source.slice(lineStart, lineEnd);
      this.#at = Math.min(lineEnd + 1, this.#source.length);
      if ((stripsTabs ? line.replace(/^\t+/, "") : line) !== end) continue;
      if (!isLiteral) this.#commands.push(...new ShellReader(this.#source.slice(start, lineStart)).#substitutions());
      return;
    }
    // The shell would take the rest of the command as text.
    throw new Unclear();
  }

  /** Without a quoted end, the shell runs what is in backquotes and in $( ). */
  #substitutions() {
    while (this.#at < this.#source.length) {
      const char = this.#source[this.#at];
      if (char === "\\") this.#at += 2;
      else if (char === "$" || char === "`") this.#expansion();
      else this.#at++;
    }
    return this.#commands;
  }
}
