# Renderer state

Each window owns one [Zustand store](../apps/desktop/src/renderer/workspace.ts). The core owns saved data. The renderer listens before requesting a snapshot and buffers events during recovery. The [reducer](../apps/desktop/src/renderer/workspace-state.ts) applies each sequence once, keeps newer drafts and brief edits, and updates related fields together. The bridge still sends ordinary snapshots.

| Owner | Reads and writes |
| --- | --- |
| App navigation | Select `selectedId`, `projectAt` or `ideasAt`. Dispatch `selected`, `project-opened` or `ideas-opened`. |
| [Conversation](../apps/desktop/src/renderer/conversation/selectors.ts) | Select `draftOf(id)`, `entryOf(id, entryId)`, `useRuns(id)` or `useRequests(id)`. The composer and Studio call `editDraft` to update and save text. An accepted send dispatches `draft-sent` with the submitted text. |
| [Transcript](../apps/desktop/src/renderer/conversation/entries.ts) | The thread selects order, comment sorting uses IDs, and each message reads its own entry. History prepends unseen IDs only if the requested cursor still matches after recovery. Appends replace one entry and preserve the other objects and both order arrays. |
| [Session status](../apps/desktop/src/renderer/session-status.ts) | Labels, groups and close controls select individual values derived from runs, requests, implementations, unread discussions and brief work. |
| [Session notes](../apps/desktop/src/renderer/session-notes.tsx) | The note is a field of its discussion. The open editor owns its text. When it closes unsaved, `note-draft` keeps the text by discussion until it is saved or cancelled. |
| [Ideas](../apps/desktop/src/renderer/ideas/ideas-state.ts), [Studio](../apps/desktop/src/renderer/studio/studio-state.ts) and [briefs](../apps/desktop/src/renderer/handoff/brief-state.ts) | Feature reducers handle core events. Select the fields the component displays under `state.workspace`. |
| React | Keep focus, hover, drag, pending dialogs and form feedback local. Lift UI state to the smallest parent that survives the transitions it needs to survive. |

## Read and update one field

Subscribe inside the component that displays the field. The [component test](../apps/desktop/test/renderer/selectors.test.tsx) exercises the same pattern for draft edits and navigation through a parent with no props.

```tsx
const text = useWorkspaceStore(draftOf(discussionId));
const editDraft = useWorkspaceStore(state => state.editDraft);
const edit = (text: string) => editDraft(discussionId, text);
```

The typed `dispatch` action changes the window's copy. Use the feature command for persistence. The store tracks the latest draft save per discussion so a late failure cannot overwrite a newer result. In an asynchronous command, read the current value with `useWorkspaceStore.getState()` after awaiting work when the latest value matters.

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
