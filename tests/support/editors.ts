import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const bundles = {
  "Visual Studio Code": "com.microsoft.VSCode",
  Cursor: "com.todesktop.230313mzl4w4u92",
  Zed: "dev.zed.Zed",
  WebStorm: "com.jetbrains.WebStorm",
} as const;
type EditorApp = keyof typeof bundles;

/** Empty apps with a real ID, and a program in place of `/usr/bin/open` that only writes down what it was asked. */
export function createEditors(root: string, ...installed: EditorApp[]) {
  const folder = join(root, "Applications");
  const log = join(root, "opened.txt");
  const failure = join(root, "opener-fails");
  const opener = join(root, "opener.sh");
  mkdirSync(folder);
  writeFileSync(opener, `#!/bin/sh\n[ -e '${failure}' ] && exit 1\nfor part in "$@"; do printf '%s\\t' "$part"; done >> '${log}'\necho >> '${log}'\n`);
  chmodSync(opener, 0o755);
  const appOf = (name: EditorApp) => join(folder, `${name}.app`);
  const install = (name: EditorApp, id: string = bundles[name]) => {
    mkdirSync(join(appOf(name), "Contents"), { recursive: true });
    writeFileSync(join(appOf(name), "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>\n`);
  };
  for (const name of installed) install(name);
  return {
    settings: { folders: [folder], opener },
    appOf,
    install,
    remove: (name: EditorApp) => rmSync(appOf(name), { recursive: true }),
    setFailing: (isFailing: boolean) => (isFailing ? writeFileSync(failure, "") : rmSync(failure, { force: true })),
    /** The arguments of each start, in order. */
    opened: () => (existsSync(log) ? readFileSync(log, "utf8").replace(/\n$/, "").split("\n").map((line) => line.split("\t").slice(0, -1)) : []),
  };
}
