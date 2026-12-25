# M3-C results

A project can name local repositories. From a discussion, a separate window shows what changed in one of them, and comments on lines go into the draft of that discussion. Octave only reads the repository. No live agent was used.

    project ── project_repositories ──┐
                                      ▼
    discussion ── "Review code" ── review window ── reads ──▶ HEAD  +  working tree
        ▲                             │                        (nothing is written)
        │                             │ ⌘Enter
        └── chip beside the draft ◀───┘ path, side, lines, excerpt, revision

## Check it

    pnpm typecheck && pnpm test
    pnpm test:e2e --scenario review
    pnpm test:e2e --scenario comments
    node tests/support/review-demo.ts /tmp/octave-review-demo   # a repository with every kind of change
    pnpm build && pnpm start --profile review                   # by hand, with the scripted agent

### Walkthrough

Use new names for the folder and the profile to start again from the beginning.

1. In the project Octave, open "Agent diagnostics". There is no "Review code" beside "Handoff", because the project has no repository.
2. Press ⌘, and open "Projects", "Octave", "Edit project". Click "Add repository…" and choose `/tmp/octave-review-demo` (⌘⇧G in the dialog takes a path). Click "Save changes" and press Escape.
3. Click "Review code". A second window opens with "Files · 8". Click "ApprovalCard.tsx".
4. Press D three times: "Side by side", "Current", "Unified". Shift+D goes back. The three buttons do the same.
5. Look at `hosts`, a link whose target is shown and not followed, `logo.png`, which is shown as a picture, `huge.log`, `legacy.ts` and `new-name.ts`. Each says what it is.
6. Go back to "ApprovalCard.tsx" and "Unified". Drag from line 2 to line 3, over the code or the numbers. Write two lines, with Enter between them, and press ⌘Enter. The window says "Nothing was sent." In the first window, the comment is above the draft and the text of the draft is as it was.
7. Click "Mark viewed". Then run `echo '// edited' >> /tmp/octave-review-demo/src/components/ApprovalCard.tsx`. Within a few seconds, "This file changed on disk." appears above the code that you were reading, and the file has "Changed" in the list. Click "Show the latest".
8. Quit, and run `pnpm start --profile review` again. The comment is still in the draft. "Review code" opens at the same file and in the same view.
9. Press ⌘Enter in the discussion. The message has the path, the lines, their code, the revision and your words, then the draft.
10. Run `git -C /tmp/octave-review-demo status --short`. It is what it was, with your own edit.

![Comment on a range](previews/m3c/05-comment-on-a-range.png)

More: [project settings](previews/m3c/01-project-settings.png), [unified](previews/m3c/02-unified.png), [side by side](previews/m3c/03-side-by-side.png), [current](previews/m3c/04-current.png), [in the draft](previews/m3c/07-in-the-draft.png), [sent](previews/m3c/19-sent-as-cards.png), [changed while reading](previews/m3c/08-changed-while-reading.png), [outdated comments](previews/m3c/11-outdated-comments.png), [link](previews/m3c/10-link.png), [pictures](previews/m3c/17-pictures-side-by-side.png), [narrow](previews/m3c/13-narrow-side-by-side.png), [narrow, files](previews/m3c/14-narrow-files.png), [narrow, comment](previews/m3c/15-narrow-comment.png).

## How it behaves

| | |
| --- | --- |
| Comparison | HEAD with the working tree. Staged, unstaged and untracked changes are one list. A version that is only staged is named |
| Several repositories | The person chooses one for each review. A discussion offers those of its own project and of the linked ones |
| Agents | Never learn about a repository, except through a comment that the person sends. Their working folder is the same as before |
| Large files | Above 1 MiB or 20 000 lines only the size is shown. A list ends at 3000 files and says so. New files that Git does not know are cut first |
| Pictures | PNG, JPEG, GIF, WebP, AVIF, BMP, icons and SVG are shown up to 10 MiB, with their size in pixels: below each other, side by side, or only the current one. An SVG also has its lines |
| Motion | The file list, its folders, marked lines and comments move at the pace of the dialogs. Nothing moves when the system asks for less motion |
| Links | The target is shown as text. Nothing behind a link is read, also when a folder on the way is a link |
| Writes | None, not even the index of Git. Octave runs only Git commands that read, without hooks, filters or a file monitor |
| Comments | Unfinished words are kept, but join the draft only with ⌘Enter. They go out with the next message, like comments on passages. Closing the window or quitting saves what is being written. Words for a comment that was sent meanwhile become a new note |
| Sent comments | The chat shows each as a card with the file, the lines, the code and the note. The agent gets text with the revision as well, which the card has in its tooltip. The card is read from that text, so older messages have it too |
| Outdated | A comment says whether its lines are the same or moved or changed. It keeps the code that it was made for |
| Viewed | Belongs to the content. Another version asks again, and the earlier content is viewed again when it comes back |
| Changes while reading | The shown version stays until "Show the latest". Octave looks every two seconds, and less often in a slow repository |
| Rights of the window | It can ask only about its own discussion, and only what a review needs |

Why not `git status` or `git diff`: both can start programs that a repository names in its settings, and can write to `.git`. Git names the files here, and Octave compares their content. A test has a hostile repository for this.

## With real agents

    pnpm live:review --rehearse   # the live test with played agents
    pnpm live:review              # uses your subscription, four messages in all

Ran once on 2026-12-25, with Claude Code (Haiku) and Codex (gpt-6-luna), and used 75,493 tokens. Each agent got two comments with one message, on line 6 of the current version and on the deleted line 9 of the original. Both named the file, the line, the side and the right answer for each. Each then got another comment in the middle of its work, read it once and followed it. The repository stayed exactly as it was, no process was left, and the sessions were removed from the history. This says nothing about long reviews or other models.

## Limits

- No colors for syntax, and no marks inside a changed line.
- Ignored files are not listed. A file of Git LFS shows a notice instead of its content.
- Above 100 MiB, a new file or one with another size is known by its size and time, so it counts as changed when it was only touched. Above 1 MiB, a file that differs only by the line endings that Git converts is listed as changed.
- Renames with other content are not searched for among very many or very large files. They are then a deleted and a new file.
- With other filters, such as git-crypt, a file that was only touched can look changed.
- Linked worktrees are not found by themselves. Add each checkout.
- A comment on lines that moved is outdated. It does not follow them.
- The review window does not open again by itself after a restart.
- Tested on macOS only.

## For other branches

- The migration is number 12, after the Design Studio ([M3-B](M3-B-results.md), 10) and the drafted briefs ([M3-A](M3-A-results.md), 11). A branch that merges later has to put its own after it. A profile that ran this branch before that merge does not open any more.
- Nothing in Handoff or the Design Studio changed. The review is a page of its own, `review.html`, so Studio could show it later.
- `renderMessage` takes code comments as a third, optional argument.
- Most of the code is in `review/` in core and in the renderer, in `review.ts` in the contracts and in `review-windows.ts` in the main process.
- `scrollIntoView` returns a promise in this Chromium. An effect that returns its result breaks React, and the types do not warn.
