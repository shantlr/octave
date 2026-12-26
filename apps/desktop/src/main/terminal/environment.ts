/**
 * Variables that Octave, Electron or a package manager set for themselves. A shell that inherited them would start
 * other Electron apps as Node, or make Git work in another repository.
 */
const own = /^(OCTAVE_|ELECTRON_|CHROME_|GIT_|npm_|pnpm_|PNPM_SCRIPT|NODE_OPTIONS$|NODE_ENV$|INIT_CWD$|SHLVL$|OLDPWD$|PWD$|_$)/;

/** What a program outside of Octave gets. */
export function cleanEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !own.test(entry[0])));
}

export function shellEnvironment(env?: NodeJS.ProcessEnv): Record<string, string> {
  const { TMUX: _tmux, TMUX_PANE: _pane, STY: _screen, COLUMNS: _columns, LINES: _lines, ...rest } = cleanEnvironment(env);
  return {
    // An app that was opened from Finder has no language, and a shell then cannot handle accents.
    ...(!rest["LC_ALL"] && !rest["LC_CTYPE"] && !rest["LANG"] && { LANG: "en_US.UTF-8" }),
    ...rest,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    TERM_PROGRAM: "Octave",
  };
}
