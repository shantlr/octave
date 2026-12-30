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

# Icons

Use `Icon` from `../controls.tsx`. All drawings are in `./icon.tsx`, one for each meaning.

- Set `small` in rows and chips. Buttons use the regular size. The line is equally thick in both, so do not size or stroke an icon in the styles.
- A new drawing uses the 16 grid, corners of 2 and one of the frames `wide` and `tall`, with few marks inside.
- `branch` is only for branches, `skill` only for skills, `discussion` only for discussions and `comment` only for comments.
- Do not type a close, check or plus sign. Arrows inside sentences and paths stay text.
