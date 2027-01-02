# Renderer shortcuts

Define the key once. Use `mod` for Command on macOS and Control elsewhere.
Pass the same definition to `label` and `ariaKeys` from `../shortcuts.ts`.

```tsx
const find = { key: "f", mod: true };

function SearchPane({ search }: { search: () => void }) {
  const pane = useRef<HTMLElement>(null);
  useShortcuts(pane, [{ ...find, run: search }]);
  return <aside ref={pane}>
    <button aria-keyshortcuts={ariaKeys(find)} onClick={search}>
      Find <kbd>{label(find)}</kbd>
    </button>
  </aside>;
}
```

- Use `SubmitButton` from `./submit-button.tsx` for the main button of a dialog, popover, form or pane. It owns Cmd+Enter, its hint, its `aria-keyshortcuts` and its disabled state, so nothing else there may bind that key. `shortcut={false}` hands the key to another button of the same place. `anywhere` is for the main action of a page or a pane. `within` names a smaller place, such as a question inside of the sidebar. The lint rule `octave/submit-button` rejects other primary buttons. One that submits nothing goes on the list in `tools/renderer-lint.js`.
- Import `useShortcuts` from `./keys.ts`. A pane participates while focus is inside it. Unmounting releases its registrations.
- Use `<Dialog shortcuts={[{ ...find, run: search }]} …>` or the same prop on `Popover`. Open overlays take precedence in native opening order. Each blocks unmatched keys unless it explicitly lists them in `allow={[find]}`. Leave Escape to the browser for ordinary dismissal and focus restoration.
- Use `useShortcuts("interaction", dragging ? [{ key: "Escape", run: cancel }] : [])` for temporary actions. The newest active interaction precedes the focused workspace pane. Unmatched keys pass through to the next layer.
- Use `"workspace"` for actions that span panes. A disabled binding still shadows its parent. Opt into `editing` or `repeat` only when intended. Local controls handle editing and navigation first.
- In development, set `sessionStorage.debugShortcuts = "1"` in DevTools to trace the layers and resolution reason. Delete the setting to stop. Duplicate chords in one active layer throw during resolution.

# Buttons that wait

Use `Button` from `./button.tsx` for every button whose click starts something that takes time, and `Form` from `./form.tsx` for a form. `SubmitButton` is a `Button` as well. Return the promise, and the rest happens by itself:

```tsx
<Button className="outline" workingText="Saving" onClick={() => save(note)}>Save</Button>

<Form onSubmit={() => save(note)}>
  <textarea />
  <SubmitButton>Save</SubmitButton>
</Form>
```

- The button turns off at once, so a second click, Enter or shortcut does nothing. After 200 ms it shows the light on its edge until the promise ends, also after a failure. It keeps its size, its words and the focus.
- Never drop the promise with `void`. The lint rule `octave/waiting-button` rejects that. A click that nobody waits for, such as copying, goes on the list in `tools/renderer-lint.js`.
- Only the button that was clicked shows the light. Turn off the others with `disabled`.
- `isWorking` is for work that goes on after the click or was started elsewhere, such as a merge that was confirmed in a dialog. It lights the button that opened the dialog.
- `workingText` takes the place of the words. The light says that something goes on, so it ends without "…". Leave it out where the button keeps its words.
- `isInstant` shows both without the 200 ms. It is only for asking the agent in a review.
- Buttons that navigate, open, select or toggle stay plain `<button>`.
- Do not draw another loading sign in a button. `BorderLight` from `./border-light.tsx` is the one light, also for `GenerationField`.

# Parts that fold

`Fold` from `./fold.tsx` opens and closes what belongs to a row, and grows or shrinks with it when it changes. Put margins and borders inside of it, so that nothing is left when it is closed. Call `reveal` instead of `scrollIntoView` for something new in there, because its end cannot be reached before the fold has grown.

# Icons

Use `Icon` from `../controls.tsx`. All drawings are in `./icon.tsx`, one for each meaning.

- Set `small` in rows and chips. Buttons use the regular size. The line is equally thick in both, so do not size or stroke an icon in the styles.
- A new drawing uses the 16 grid, corners of 2 and one of the frames `wide` and `tall`, with few marks inside.
- `branch` is only for branches, `skill` only for skills, `discussion` only for discussions and `comment` only for comments.
- Do not type a close, check or plus sign. Arrows inside sentences and paths stay text.
