# Renderer state

Each window owns one [Zustand store](../apps/desktop/src/renderer/workspace.ts). The core owns saved data. The renderer listens before requesting a snapshot and buffers events during recovery. The [reducer](../apps/desktop/src/renderer/workspace-state.ts) applies each sequence once, keeps newer brief edits, and updates related fields together. The bridge still sends ordinary snapshots, with the content of single discussions [only for those on screen](#what-is-loaded-when).

| Owner | Reads and writes |
| --- | --- |
| App navigation | Select `selectedId` or `projectAt`. Dispatch `selected` or `project-opened`. Ideas is a dialog over whichever of them is on screen, so it changes neither. |
| [Loader](../apps/desktop/src/renderer/loader.ts) | Keeps the window in step with the core and brings in content. Show a discussion or the Ideas of a project with `useContent(id)` or `useProjectIdeas(id)`. |
| [Conversation](../apps/desktop/src/renderer/conversation/selectors.ts) | Select `entryOf(id, entryId)`, `useRuns(id)` or `useRequests(id)`. |
| [Drafts](../apps/desktop/src/renderer/drafts.ts) | Every prompt editor calls `useDraft(place)`. See [below](#drafts). |
| [Transcript](../apps/desktop/src/renderer/conversation/entries.ts) | The thread selects order, comment sorting uses IDs, and each message reads its own entry. History prepends unseen IDs only if the requested cursor still matches after recovery. Appends replace one entry and preserve the other objects and both order arrays. |
| [Session status](../apps/desktop/src/renderer/session-status.ts) | Labels, groups and close controls select individual values derived from runs, requests, implementations, unread discussions and brief work. |
| [Session notes](../apps/desktop/src/renderer/session-notes.tsx) | The note is a field of its discussion. The open editor owns its text. When it closes unsaved, `note-draft` keeps the text by discussion until it is saved or cancelled. |
| [Ideas](../apps/desktop/src/renderer/ideas/ideas-state.ts), [Studio](../apps/desktop/src/renderer/studio/studio-state.ts) and [briefs](../apps/desktop/src/renderer/handoff/brief-state.ts) | Feature reducers handle core events. Select the fields the component displays under `state.workspace`. |
| [Ideas dialog](../apps/desktop/src/renderer/ideas/page-view.ts) | The open dialog owns its filter, search, selected note and scroll position. When it closes, `useIdeas` keeps them by project, and the width of the editor, until the window closes. The position is the first visible row, so new notes above do not move it. `BeforeClose` reads it while the dialog still has a layout. |
| [Quick idea](../apps/desktop/src/renderer/ideas/quick-idea.tsx) | The text is the `idea` draft of its project, so every discussion and page of the project opens the same one. `useIdeas` submits it and keeps the notice that says what came of it. |
| [Git tab](../apps/desktop/src/renderer/commits/git-tab.tsx) | The tab keeps the chosen repository and Hide remotes. Each repository has its own filter, highlight, selection and fetch, which end when another one is chosen. The [layout](../apps/desktop/src/renderer/commits/graph-layout.ts) is a plain function of commits and branches. |
| [Commits in a review](../apps/desktop/src/renderer/review/commits-tab.tsx) | `useDiscussionPanes` keeps which tab a review shows, so opening a comment or a turn leads back to the changes. Both tabs stay mounted, so an open file, an unfinished comment and a chosen commit outlive a switch. The commits [follow the look at the merge](../apps/desktop/src/renderer/review/use-implementation-commits.ts) and end with the merge. |
| [Terminal](../apps/desktop/src/renderer/terminal/store.ts) | A store of its own mirrors what the main process has open. The window adds the shown tab, the chosen repository, shells that are just starting and unsaved new commands. Reloading clears it. |
| React | Keep focus, hover, drag, pending dialogs and form feedback local. Lift UI state to the smallest parent that survives the transitions it needs to survive. |

## What is loaded when

`getWorkspace(view)` names what the window shows. Without a view, it returns everything, for tools and tests.

| Data | Loaded | Needed by |
| --- | --- | --- |
| Projects, discussions, recent sessions, repositories, shared branches, settings, messages waiting for an agent | With every snapshot | Sidebar, pages, composer queue |
| Implementations without the text of their scope | With every snapshot | Sidebar, status, Review |
| The last run, live runs and pending questions of every open discussion | With every snapshot | Sidebar status, notifications, quick answers |
| How far the briefs of a discussion are (`outlines`), and where one is being drafted (`drafting`) | With every snapshot. Updated by `brief.outlined` and `brief.draft-changed` | Counts and the order of briefs in the sidebar, the question before closing |
| Latest messages, comments, decisions, briefs, designs, turns, linked ideas and the scope | When a discussion is opened, together with its threads and the discussion that planned it | Conversation and its panes |
| Older messages, closed threads | On request | Conversation |
| Ideas and suggestions of a project | When its Ideas dialog is opened. A repair brings them again while it is open | Ideas dialog |
| Drafts | When their editor opens. A repair also asks for those of messages that wait for an agent | Composer, dialogs |
| One line about each closed session | When History is open. The first message only without a goal | History |
| Messages and scope of a closed session | When it is opened in History | History reader |
| The commits of an implementation | When its Commits tab is visible. The count comes with the merge preview | Review |

Content that was loaded once stays and follows its events. Events of a discussion that nobody opened only change what the sidebar shows. `discussion.get` answers with the number of the last event it includes. The loader waits for that event, and then applies later ones to the new content once more, so nothing is missing or there twice. What the window already had is never replaced by an answer.

A missing event leads to a new snapshot, as before. It contains only what is on screen. Other discussions load again when they are opened, and `replied` marks those with a reply that was missed as unread. An answer that waits two seconds for an event also leads to a new snapshot. A failed request stays failed until the person tries again.

## Drafts

A place is the ID of a discussion for its message, or a project and purpose for a prompt or an idea in a dialog. A quick fix also has the session it was asked for in. Unsent text stays on disk until it is sent or cleared.

| Moment | What happens |
| --- | --- |
| An editor opens | `useDraft` loads the text and keeps it in the window. Text typed before the answer arrives joins what was saved. |
| A key is pressed | The text goes to the core at once. The core takes saves in order, so an earlier one cannot bring back older text. Only the answer to the latest save counts. |
| The editor closes | The window drops its copy as soon as the last save is confirmed. A failed save is tried again, and its text stays in the window until it is on disk. |
| A message or launch is accepted | The core clears the submitted text in the same transaction. `clearSubmitted` does so in the window. Newer words stay in both. |
| An idea is submitted | `idea.capture` saves the idea and clears its draft in the same transaction. A retry with the same words keeps the ID, so a lost answer saves it once. |
| A new discussion starts | `prompts.move` takes the prompt into the session in one transaction. |
| The answer to a message gets lost | `holdDraft` keeps the text for a retry, because the core may have cleared it. |

Use `changeDraft` to add to a draft that may have left the screen, such as an attachment that took a moment. It loads the text first.

## Read and update one field

Subscribe inside the component that displays the field. The [component test](../apps/desktop/test/renderer/selectors.test.tsx) exercises the same pattern for draft edits and navigation through a parent with no props.

```tsx
const { text, edit } = useDraft(discussionId);
```

The typed `dispatch` action changes the window's copy. Use the feature command for persistence. In an asynchronous command, read the current value with `useWorkspaceStore.getState()` after awaiting work when the latest value matters.

Prefer a primitive or an existing reference. After loading, `useWorkspaceFields(({ projects, ideas }) => ({ projects, ideas }))` shallowly compares a group of fields. Use a feature selector for derived collections. Selectors run on every store notification, even when React skips the render. Keep new state out of the app shell unless it controls the shell itself. Project pages and dialogs still receive grouped workspace metadata while open.

## Render measurements

Run `pnpm test render.test.tsx --silent=false` for the [component benchmark](../apps/desktop/test/renderer/render.test.tsx). The comparison used the renderer from `71eed75ce8` and the changed renderer with the same fixture, spies and React development build. Each discussion had 50 turns and a streaming last reply. With the Brief pane open, ten rounds each delivered one foreground chunk, one background chunk and one input event. The background run then completed. The user switched to it and back five times.

| Measured work | Before | After |
| --- | ---: | ---: |
| Stream renders per unrelated sidebar group, composer, transcript container and open Brief pane | 20 each | 0 each |
| Stream renders of the first reply's Markdown | 0 | 0 |
| Stream renders of the last reply's Markdown, including deferred work | 20 | 20 |
| Typing renders per transcript container and unrelated sidebar group | 10 each | 0 each |
| Typing renders of the composer | 10 | 10 |
| Background completion renders of an unrelated row | 1 | 0 |
| React Profiler total for streams, typing and completion | 67.24 ms | 8.45 ms |
| Mean input event through React settling | 2.67 ms | 0.74 ms |
| First switch to the background discussion | 32.26 ms | 46.93 ms |
| Median of five switches to that discussion | 22.94 ms | 23.30 ms |

Times are medians across five fresh Vitest runs. Input and switch times include event handling and React work through `act`. jsdom omits browser layout and paint. The first switch slowed down in this fixture. Repeated switching was close to baseline. The tests enforce render counts and content, with timing reported for comparison only.
