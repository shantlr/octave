# Open in an editor

The menu of a project opens its repositories in an editor, and the header of an implementation opens its worktree. The editor is chosen once, in Settings → Projects. Until then, it is VS Code if that is installed, and otherwise the first one in the list.

    window                        main process                     core
    ──────                        ────────────                     ────
    project menu ── editor.open ─▶ Editors ── repository.place ──▶ the person's own folder
    header       ── editor.open ─▶         ── terminal.place ────▶ the worktree, as for the terminal
    settings     ── editor.choose ▶        ── editor.json in the profile

The page names an editor from the list and a repository or an implementation. Only the main process knows the folder, and it checks the folder and the editor again at each click.

| | |
| --- | --- |
| Editors | VS Code, Cursor, Windsurf, Zed, Sublime Text, IntelliJ IDEA, WebStorm, Android Studio, Xcode. Found in `/Applications` and `~/Applications` by name and bundle ID |
| Looking for them | When a button or menu that opens an editor appears or gets the pointer, and when the setting opens. While the setting is on screen, also when the window gets the focus |
| A chosen editor that is gone | Stays chosen, and a click says so. Octave never opens another one than the button names |
| Worktree | Has to be the one that Octave made, on its branch. During a rebase it does not open |
| Repeated clicks | Count as one until three seconds after the system has started the editor |
| Other systems than macOS | Show neither the actions nor the setting |

The code is in [editors.ts](../apps/desktop/src/main/editors.ts) and [renderer/editors](../apps/desktop/src/renderer/editors/editors.ts). Tests use empty apps and a script in place of `/usr/bin/open`, so no editor starts. Without them, a test profile has no editor.

    pnpm check editors.test.ts open-worktree.test.tsx --scenario open-in
